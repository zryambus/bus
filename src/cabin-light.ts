import * as THREE from 'three'

// The bus stays at the origin while the street moves. Shared character materials
// therefore pick up the same light as the seats when a passenger boards.
const lower = new THREE.Uniform(new THREE.Vector3())
const upper = new THREE.Uniform(new THREE.Vector3())
export const cabinNight = new THREE.Uniform(0)
export const cabinBrightness = new THREE.Uniform(0)
const configured = new WeakSet<THREE.Material>()

export function setCabinBounds(half: number, floor: number, ceiling: number, front: number, rear: number) {
  lower.value.set(-half, floor, front)
  upper.value.set(half, ceiling, rear)
}

export function receiveCabinLight(mat: THREE.MeshStandardMaterial) {
  if (configured.has(mat)) return
  configured.add(mat)
  const previous = mat.onBeforeCompile
  // The RoAZ interior texture includes baked daylight on seats and handrails.
  const bakedInterior = mat.name === 'Roaz5236_Interior'
  const key = mat.customProgramCacheKey()
  mat.customProgramCacheKey = () => key + (bakedInterior ? '/baked-cabin' : '/cabin')
  mat.onBeforeCompile = function(shader, renderer) {
    previous.call(this, shader, renderer)
    Object.assign(shader.uniforms, { cabinMin: lower, cabinMax: upper, cabinBrightness, cabinNight })
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCabinPosition;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvCabinPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vCabinPosition;
        uniform vec3 cabinMin, cabinMax;
        uniform float cabinBrightness, cabinNight;`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        vec3 edge = min(vCabinPosition - cabinMin, cabinMax - vCabinPosition);
        vec3 n = inverseTransformDirection(normal, viewMatrix);
        float inside = smoothstep(-0.04, 0.05, min(edge.x, min(edge.y, edge.z)));
        // Light reaches the inner lining right up to the walls and roof. Keep
        // outward-facing paint dark, including where both share one texture.
        float side = smoothstep(0.04, 0.24, edge.x) + max(0.0, -sign(vCabinPosition.x) * n.x);
        float end = smoothstep(0.04, 0.36, edge.z) + max(0.0, vCabinPosition.z < (cabinMin.z + cabinMax.z) * 0.5 ? n.z : -n.z);
        float roof = smoothstep(0.03, 0.3, cabinMax.y - vCabinPosition.y) + max(0.0, -n.y);
        inside *= min(1.0, side) * min(1.0, end) * min(1.0, roof);
        vec3 toCeiling = normalize(vec3(-vCabinPosition.x, max(0.2, cabinMax.y - vCabinPosition.y), 0.0));
        inside *= 0.50 + 0.50 * max(0.0, dot(n, toCeiling));
        float windowGlow = (1.0 - smoothstep(0.55, 0.92, diffuseColor.a)) * smoothstep(0.75, 1.05, vCabinPosition.y);
        totalEmissiveRadiance += vec3(0.30, 0.19, 0.08) * windowGlow * cabinBrightness;
        ${bakedInterior ? 'totalEmissiveRadiance *= 1.0 - 0.97 * cabinNight * (1.0 - cabinBrightness);' : ''}
        reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(1.65, 1.34, 0.90) * inside * cabinBrightness;`)
  }
}
