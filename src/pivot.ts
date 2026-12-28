import * as THREE from 'three'

/** A node of the model turned around an axis given in bus space, whatever its rest pose is. */
export class Pivot {
  private rest: THREE.Quaternion
  private parent = new THREE.Quaternion()
  private inv = new THREE.Quaternion()
  private q = new THREE.Quaternion()
  constructor(private node: THREE.Object3D, private axis: THREE.Vector3) {
    this.rest = node.quaternion.clone()
    node.parent!.getWorldQuaternion(this.parent) // the bus is still at identity here
    this.inv.copy(this.parent).invert()
  }
  set(angle: number) {
    this.q.setFromAxisAngle(this.axis, angle)
    this.node.quaternion.copy(this.inv).multiply(this.q).multiply(this.parent).multiply(this.rest)
  }
}
