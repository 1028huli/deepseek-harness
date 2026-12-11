import { Matrix4 } from 'three'

/**
 * Project the low-detail model in software when WebGL cannot create a context.
 * @param {HTMLCanvasElement} canvas - Replacement preview canvas.
 * @returns A Canvas2D driver using the same engine transforms and perspective camera.
 */
export function engineCanvasRenderer(canvas) {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is unavailable')
  const viewProjection = new Matrix4()
  const transform = new Matrix4()
  const geometries = new WeakMap()
  const colors = new Map()
  function palette(material) {
    const color = material.color.getHex()
    if (!colors.has(color)) {
      const rgb = [color >> 16, (color >> 8) & 255, color & 255]
      colors.set(color, Array.from({ length: 9 }, (_, index) => {
        const shade = .54 + index * .065
        return 'rgb(' + rgb.map((v) => Math.round(v * shade)).join(',') + ')'
      }))
    }
    return colors.get(color)
  }

  return {
    setSize(width, height) {
      const ratio = Math.min(1, 720 / width)
      canvas.width = Math.max(1, Math.round(width * ratio))
      canvas.height = Math.max(1, Math.round(height * ratio))
    },
    render(root, camera, cut) {
      const { width, height } = canvas
      camera.updateMatrixWorld()
      root.updateMatrixWorld()
      viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      const polygons = []
      root.traverseVisible((mesh) => {
        if (!mesh.isMesh || Array.isArray(mesh.material) || !mesh.material.color || mesh.material.opacity < .28) return
        const geometry = mesh.geometry
        const pos = geometry.attributes.position
        let points = geometries.get(geometry)
        if (!points) {
          points = new Float32Array(pos.count * 4)
          geometries.set(geometry, points)
        }
        const cm = transform.multiplyMatrices(viewProjection, mesh.matrixWorld).elements
        const wm = mesh.matrixWorld.elements
        for (let i = 0; i < pos.count; i++) {
          const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
          const w = cm[3]*x + cm[7]*y + cm[11]*z + cm[15]
          points[i*4] = (1 + (cm[0]*x + cm[4]*y + cm[8]*z + cm[12])/w) * width/2
          points[i*4+1] = (1 - (cm[1]*x + cm[5]*y + cm[9]*z + cm[13])/w) * height/2
          points[i*4+2] = w
          points[i*4+3] = wm[2]*x + wm[6]*y + wm[10]*z + wm[14]
        }
        const index = geometry.index?.array
        const end = index?.length ?? pos.count
        const shades = palette(mesh.material)
        function triangle(a,b,c) {
          const [ax,ay,z1] = a, [bx,by,z2] = b, [cx,cy,z3] = c
          const ux = bx-ax, uy = by-ay, vx = cx-ax, vy = cy-ay
          const area = ux*vy - uy*vx
          if (area >= -.3 || Math.max(Math.abs(ux), Math.abs(uy), Math.abs(vx), Math.abs(vy)) > width*.62) return
          const light = (ux*(z3-z1)-vx*(z2-z1)) * 650 / area
          const shade = Math.max(0, Math.min(8, Math.round(5+light)))
          polygons.push([z1+z2+z3, ax,ay,bx,by,cx,cy,shades[shade]])
        }
        const slice = (i) => points.subarray(i,i+4)
        for (let i = 0; i + 2 < end; i += 3) {
          const a = (index?.[i] ?? i)*4, b = (index?.[i+1] ?? i+1)*4, c = (index?.[i+2] ?? i+2)*4
          if (Math.min(points[a+2],points[b+2],points[c+2]) <= camera.near) continue
          const az = points[a+3], bz = points[b+3], cz = points[c+3], edge = .073
          if (!cut || Math.max(az,bz,cz) <= edge) {
            triangle(slice(a),slice(b),slice(c))
          } else if (Math.min(az,bz,cz) <= edge) {
            const clipped = []
            for (const [from,to] of [[a,b],[b,c],[c,a]]) {
              const start = points[from+3], end = points[to+3]
              if (start <= edge) clipped.push(slice(from))
              if ((start <= edge) === (end <= edge)) continue
              const t = (edge-start)/(end-start)
              const w0 = (1-t)*points[from+2], w1=t*points[to+2], w=w0+w1
              clipped.push([(w0*points[from]+w1*points[to])/w,
                (w0*points[from+1]+w1*points[to+1])/w,w])
            }
            if (clipped.length >= 3) triangle(clipped[0],clipped[1],clipped[2])
            if (clipped.length === 4) triangle(clipped[0],clipped[2],clipped[3])
          }
        }
      })
      polygons.sort((a,b) => b[0] - a[0])
      ctx.clearRect(0, 0, width, height)
      for (const [,ax,ay,bx,by,cx,cy,color] of polygons) {
        ctx.beginPath()
        ctx.moveTo(ax,ay); ctx.lineTo(bx,by); ctx.lineTo(cx,cy); ctx.closePath()
        ctx.fillStyle = color
        ctx.fill()
      }
    },
    dispose() {},
  }
}
