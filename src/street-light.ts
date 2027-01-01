import * as THREE from 'three'

export const LAMP_SPACING = 24
export const FAR_LAMP_X = -10.7, NEAR_LAMP_X = 7.8
export const streetBrightness = new THREE.Uniform(0)
export const lampZ = new THREE.Uniform(0)
export const ONCOMING_CARS = 7, ONCOMING_LANE_X = -7.3
export const carNoseZ = new THREE.Uniform(new Float32Array(ONCOMING_CARS))

/** Evaluate the nearest lamp in each staggered row, even on moving pedestrians. */
export function receiveStreetLight(mat: THREE.Material, passenger = false) {
  const previous = mat.onBeforeCompile
  const key = mat.customProgramCacheKey()
  mat.customProgramCacheKey = () => key + (passenger ? '/pedestrian' : '/street')
  mat.onBeforeCompile = function(shader, renderer) {
    previous.call(this, shader, renderer)
    Object.assign(shader.uniforms, { streetBrightness, lampZ, carNoseZ })
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vStreetPosition;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvStreetPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vStreetPosition;
        uniform float streetBrightness, lampZ;
        uniform float carNoseZ[${ONCOMING_CARS}];
        float lowBeams(vec3 p, vec3 n) {
          float lateral = p.x - (${ONCOMING_LANE_X});
          if (streetBrightness <= 0.0 || abs(lateral) > 4.5 || p.y > 0.85) return 0.0;
          // All cars travel towards +Z. The closest car behind this point
          // supplies the light, including when traffic queues at a crossing.
          float ahead = 18.0;
          for (int i = 0; i < ${ONCOMING_CARS}; i++) {
            float dz = p.z - carNoseZ[i];
            if (dz >= 0.0) ahead = min(ahead, dz);
          }
          float reach = (1.0 - smoothstep(5.0, 18.0, ahead)) * smoothstep(0.0, 1.0, ahead);
          float width = 0.32 + 0.18 * ahead;
          vec2 offset = (vec2(lateral) + vec2(-0.65, 0.65)) / width;
          vec2 beams = exp(-offset * offset);
          float cutoff = 1.0 - smoothstep(0.42, 0.80, p.y + 0.016 * ahead);
          return reach * cutoff * (beams.x + beams.y) * (0.25 + 0.75 * max(0.0, max(n.y, -n.z)));
        }
        float streetLamp(vec3 p, vec3 n, float x, float z) {
          float dz = mod(z - p.z + ${LAMP_SPACING / 2}.0, ${LAMP_SPACING}.0) - ${LAMP_SPACING / 2}.0;
          vec3 toLamp = vec3(x - p.x, 6.9 - p.y, dz);
          float distanceSq = dot(toLamp, toLamp);
          float diffuse = max(0.0, dot(n, normalize(toLamp)));
          return (0.32 + diffuse) * 34.0 / (22.0 + distanceSq);
        }`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        vec3 streetNormal = inverseTransformDirection(normal, viewMatrix);
        float streetLight = streetLamp(vStreetPosition, streetNormal, ${FAR_LAMP_X}, lampZ)
          + streetLamp(vStreetPosition, streetNormal, ${NEAR_LAMP_X}, lampZ + ${LAMP_SPACING / 2}.0);
        ${passenger ? `// Passengers board the stationary bus from the moving pavement.
          vec3 outside = max(cabinMin - vStreetPosition, vStreetPosition - cabinMax);
          streetLight *= smoothstep(-0.15, 0.3, max(outside.x, outside.z));` : ''}
        vec3 roadLight = vec3(1.0, 0.82, 0.58) * streetLight
          + vec3(2.4, 2.25, 1.9) * lowBeams(vStreetPosition, streetNormal);
        reflectedLight.indirectDiffuse += diffuseColor.rgb * roadLight * streetBrightness;`)
  }
}
