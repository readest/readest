import Foundation

/// Reusable clipped 64-hinge mesh, the Swift twin of the Android
/// `NativePaperMesh` and the browser `buildPageCurlMesh`. Each vertex is
/// `u, v, x, y, z, shade`; shade >= 1 marks the paper's back.
final class NativePaperMesh {
  private(set) var vertices = [Float](repeating: 0, count: 8192)
  private(set) var count = 0
  private var rect = [Double](repeating: 0, count: 16)
  private var inner = [Double](repeating: 0, count: 8)
  private var a = [Double](repeating: 0, count: 16)
  private var b = [Double](repeating: 0, count: 16)
  private var width = 1.0
  private var height = 1.0
  // A spread turns only its outer column; [origin, width] is that leaf.
  private var origin = 0.0
  private var leaf = 1.0
  private var nx = 1.0
  private var ny = 0.0
  private var fold = 0.0
  private var step = 0.0
  private var rtl = false
  /// The leaf is drawn without the rest of its spread, from a texture of its own.
  private var alone = false
  private let angle = Double.pi / 65
  private let cosines: [Double]
  private let sines: [Double]
  private let sumX: [Double]
  private let sumZ: [Double]

  init() {
    let angle = self.angle
    let sinHalf = sin(angle / 2)
    cosines = (0..<65).map { cos(Double($0) * angle) }
    sines = (0..<65).map { sin(Double($0) * angle) }
    sumX = (0..<65).map {
      sin(Double($0) * angle / 2) / sinHalf * cos((Double($0) * angle - angle) / 2)
    }
    sumZ = (0..<65).map {
      sin(Double($0) * angle / 2) / sinHalf * sin((Double($0) * angle - angle) / 2)
    }
  }

  /// Signed distance from a source point to the current fold line.
  private func distance(_ x: Double, _ y: Double) -> Double {
    (x - fold) * nx + (y - height / 2) * ny
  }

  /// Clip a polygon to one side of a hinge into preallocated storage.
  private func clip(
    _ input: [Double], _ size: Int, _ edge: Double, _ above: Bool, _ output: inout [Double]
  ) -> Int {
    var n = 0
    for i in 0..<size {
      let j = (i + 1) % size
      let ax = input[i * 2], ay = input[i * 2 + 1]
      let bx = input[j * 2], by = input[j * 2 + 1]
      let da = distance(ax, ay) - edge, db = distance(bx, by) - edge
      let ia = above ? da >= 0 : da <= 0
      let ib = above ? db >= 0 : db <= 0
      if ia {
        output[n * 2] = ax
        output[n * 2 + 1] = ay
        n += 1
      }
      if ia != ib {
        let t = da / (da - db)
        output[n * 2] = ax + (bx - ax) * t
        output[n * 2 + 1] = ay + (by - ay) * t
        n += 1
      }
    }
    return n
  }

  /// Project a source point through the hinge rotations and append its textured vertex.
  private func vertex(_ x: Double, _ y: Double, _ deform: Bool) {
    let sourceX = origin + x
    var px = sourceX, py = y, z = 0.0, shade = 0.0
    let s = distance(x, y)
    if deform && s > 0 && step < 1e-6 {
      // A spread leaf with no bend left lies flat on the facing column.
      px -= 2 * s * nx
      py -= 2 * s * ny
    } else if deform && s > 0 {
      let band = min(64, Int(floor(s / step + 1e-7)))
      let remainder = s - Double(band) * step
      let bentX = step * sumX[band] + remainder * cosines[band]
      z = step * sumZ[band] + remainder * sines[band]
      px -= (s - bentX) * nx
      py -= (s - bentX) * ny
      shade = max(0, 0.25 - abs(0.25 - min(64, s / step) / 128))
    }
    let across = alone ? x / leaf : sourceX / width
    vertices[count] = Float(rtl ? 1 - across : across)
    vertices[count + 1] = Float(y / height)
    vertices[count + 2] = Float(rtl ? width - px : px)
    vertices[count + 3] = Float(py)
    vertices[count + 4] = Float(z)
    vertices[count + 5] = Float(shade)
    count += 6
  }

  /// Projected screen coordinate of a stored vertex, matching the vertex shader.
  private func projected(_ index: Int, _ vertical: Bool) -> Double {
    let depth = 2.0 * Double(vertices[index + 4]) / (7.0 * width)
    return vertical
      ? (Double(vertices[index + 3]) - height / 2 - depth * height / 2) / (1 - depth)
      : (Double(vertices[index + 2]) - width / 2) / (1 - depth)
  }

  /// Triangulate a clipped polygon and mark back-facing triangles for shading.
  private func emit(_ polygon: [Double], _ size: Int, _ deform: Bool) {
    guard size >= 3 else { return }
    for i in 1..<(size - 1) {
      vertex(polygon[0], polygon[1], deform)
      vertex(polygon[i * 2], polygon[i * 2 + 1], deform)
      vertex(polygon[(i + 1) * 2], polygon[(i + 1) * 2 + 1], deform)
      let base = count - 18
      let ax = projected(base, false), ay = projected(base, true)
      let bx = projected(base + 6, false), by = projected(base + 6, true)
      let cx = projected(base + 12, false), cy = projected(base + 12, true)
      let area = ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) * (rtl ? -1 : 1)
      if area < 0 {
        vertices[base + 5] += 1
        vertices[base + 11] += 1
        vertices[base + 17] += 1
      }
    }
  }

  /// Place the fold and bend of the leaf at `p`: 0 lies flat, 1 is turned.
  private func foldAt(_ p: Double, _ grabY: Double, _ spread: Bool) {
    leaf = spread ? width / 2 : width
    origin = width - leaf
    let slope = (0.2 - 2 * (grabY - 0.5)) * (1 - p)
    let norm = hypot(1.0, slope)
    nx = 1 / norm
    ny = slope / norm
    // A spread leaf tightens to nothing so it lands flat on the facing column.
    let bend = leaf * 0.7 * (spread ? 1 - p * p : 1.0)
    fold = leaf - (leaf + bend) * p
    step = bend / 64 / norm
  }

  /// The hinge where the roll has made a quarter turn: its outline seen from above.
  private static let outlineHinge = 33.0

  /// Progress and grabY of a dragged leaf whose edge has moved as far as the finger: `distance`,
  /// in page widths. The finger went down at `row` (0 is the top), and the edge is followed at
  /// that height. It is the leaf's free edge, except for a single page coming back, whose free edge is
  /// off the page for most of the way: the outline of its roll leads that one in from the spine.
  /// The browser's `curlFollowing` and the Android `following` are its twins.
  func following(
    _ w: Double, _ h: Double, _ distance: Double, _ grabY: Double, _ row: Double, _ forward: Bool,
    _ columns: Int
  ) -> (progress: Float, grabY: Float) {
    width = w
    height = h
    let spread = columns >= 2
    // Tilt the fold in over the first half leaf. Tilted from the start, it
    // would throw the far corner well ahead of the finger.
    let tilted = 0.6 + (grabY - 0.6) * min(1, distance * (spread ? 4 : 2))
    let target = forward ? 1 - distance : distance
    var flat = 0.0
    var turned = target < 1 ? 1.0 : 0.0
    for _ in 0..<24 {
      let p = (flat + turned) / 2
      foldAt(p, tilted, spread)
      if leadingEdge(row, !forward && !spread) > target { flat = p } else { turned = p }
    }
    return (Float(forward ? turned : 1 - turned), Float(tilted))
  }

  /// Where the leaf's free edge, or the `outline` of its roll, shows across the page at `row` down
  /// the screen, in page sizes.
  private func leadingEdge(_ row: Double, _ outline: Bool) -> Double {
    let quarter = Self.outlineHinge * step
    var shown = 0.0
    // A tilted fold and the camera, level with the page's bottom, both carry
    // lifted paper up the page: close in on the paper that shows at `row`,
    // rather than the paper that lay there. Once the whole edge has left that
    // height, its nearest corner is followed.
    var y = row * height
    for _ in 0..<8 {
      var x = leaf
      var s = distance(x, y)
      var ds = ny
      if outline && s > quarter {
        x -= (s - quarter) / nx
        s = quarter
        ds = 0
      }
      var bentX = s
      var z = 0.0
      var cosine = 1.0
      var sine = 0.0
      if s > 0 {
        let band = Int(min(64, floor(s / step + 1e-7)))
        let remainder = s - Double(band) * step
        bentX = step * sumX[band] + remainder * cosines[band]
        z = step * sumZ[band] + remainder * sines[band]
        cosine = cosines[band]
        sine = sines[band]
      }
      let lift = s - bentX
      let depth = 1 - 2 * z / (7 * width)
      shown = 0.5 + ((origin + x - lift * nx) / width - 0.5) / depth
      let up = (y - lift * ny - height) / depth
      // Newton's step: plain ones close in too slowly on a steep fold.
      let slope = (1 - (1 - cosine) * ny * ds + 2 * up * sine * ds / (7 * width)) / depth
      y += ((row - 1) * height - up) / max(0.1, slope)
      if !outline { y = max(0, min(height, y)) }
    }
    return shown
  }

  /// Build the current fold into reusable vertex storage and return the vertex count.
  /// `leafOnly` leaves out the inner column of a spread. `blank` samples only the paper's
  /// colour, near a corner of the page.
  @discardableResult
  func build(
    _ w: Int, _ h: Int, _ progress: Float, _ grabY: Float, _ mirrored: Bool, _ columns: Int = 1,
    leafOnly: Bool = false, blank: Bool = false
  ) -> Int {
    width = Double(w)
    height = Double(h)
    rtl = mirrored
    count = 0
    alone = leafOnly
    let p = Double(min(max(progress, 0), 1))
    let spread = columns >= 2
    if !spread && p >= 1 { return 0 }
    foldAt(p, Double(grabY), spread)
    rect[0] = 0; rect[1] = 0
    rect[2] = leaf; rect[3] = 0
    rect[4] = leaf; rect[5] = height
    rect[6] = 0; rect[7] = height
    if spread && !leafOnly {
      inner[0] = -origin; inner[1] = 0
      inner[2] = 0; inner[3] = 0
      inner[4] = 0; inner[5] = height
      inner[6] = -origin; inner[7] = height
      emit(inner, 4, false)
    }
    if p <= 0 {
      emit(rect, 4, false)
      if blank {
        for i in stride(from: 0, to: count, by: 6) {
          vertices[i] = Float(2.5 / width)
          vertices[i + 1] = Float(2.5 / height)
        }
      }
      return count / 6
    }
    if step < 1e-6 {
      emit(rect, 4, true)
      return count / 6
    }
    var n = clip(rect, 4, 0, false, &a)
    emit(a, n, true)
    for band in 0..<64 {
      n = clip(rect, 4, Double(band) * step, true, &a)
      let m = clip(a, n, Double(band + 1) * step, false, &b)
      emit(b, m, true)
    }
    n = clip(rect, 4, 64 * step, true, &a)
    emit(a, n, true)
    return count / 6
  }
}
