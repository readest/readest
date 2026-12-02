import WidgetKit
import SwiftUI

extension View {
  /// Adaptive widget card surface: paper-white in light mode, near-black in
  /// dark mode. Uses containerBackground on iOS 17+ (required there) and a
  /// plain background on the iOS 15/16 deployment floor.
  @ViewBuilder
  func widgetCardBackground() -> some View {
    if #available(iOS 17.0, *) {
      containerBackground(Color(.systemBackground), for: .widget)
    } else {
      background(Color(.systemBackground))
    }
  }
}

extension Image {
  /// Keeps a book cover in full color on a tinted or clear Home Screen. Those
  /// render the widget in accented mode, which paints every opaque pixel of an
  /// image white unless the image opts out (iOS 18+).
  @ViewBuilder
  func fullColorInAccentedMode() -> some View {
    if #available(iOS 18.0, *) {
      widgetAccentedRenderingMode(.fullColor)
    } else {
      self
    }
  }
}

private func bookURL(_ hash: String) -> URL { URL(string: "readest://book/\(hash)")! }

// MARK: - Progress Bar (overlaid along the bottom of the cover)
private struct ProgressBar: View {
  let percent: Int
  var body: some View {
    GeometryReader { geo in
      ZStack(alignment: .leading) {
        Capsule().fill(Color.white.opacity(0.35))
        Capsule().fill(Color.accentColor)
          .frame(width: geo.size.width * CGFloat(min(100, max(0, percent))) / 100)
      }
    }
    .frame(height: 3)
  }
}

// MARK: - Cover Cell (shared by all widget families)
// A single cover is fitted whole into its cell; a row of covers is
// center-cropped to fill theirs. The % badge and the progress bar sit on the
// cover itself. Missing-cover fallback shows a tinted tile with the title.
private struct CoverCell: View {
  @Environment(\.widgetRenderingMode) private var renderingMode
  let book: WidgetSnapshotBook
  let fitCover: Bool

  var body: some View {
    artwork
      .overlay(alignment: .bottom) {
        ProgressBar(percent: book.percent)
          .padding(.horizontal, 6)
          .padding(.bottom, 5)
      }
      .clipShape(RoundedRectangle(cornerRadius: 8))
      // % badge – outside the clipShape so it is never trimmed
      .overlay(alignment: .topTrailing) {
        Text("\(book.percent)%")
          .font(.system(size: 10, weight: .semibold))
          .foregroundColor(.white)
          .padding(.horizontal, 5)
          .padding(.vertical, 3)
          .background(Color.black.opacity(0.6))
          .clipShape(Capsule())
          .padding(5)
      }
  }

  @ViewBuilder private var artwork: some View {
    if let image = WidgetSnapshotStore.coverImage(for: book.hash) {
      if fitCover {
        Image(uiImage: image).resizable().fullColorInAccentedMode()
          .aspectRatio(contentMode: .fit)
      } else {
        // Color.clear takes the cell's size; the filled cover is cropped to it.
        Color.clear.overlay {
          Image(uiImage: image).resizable().fullColorInAccentedMode()
            .aspectRatio(contentMode: .fill)
        }
      }
    } else {
      // Accented mode paints the fill and the title one color, so keep the
      // fill translucent there or the tile shows as a blank rectangle.
      Color(.secondarySystemBackground)
        .opacity(renderingMode == .accented ? 0.3 : 1)
        .overlay(alignment: .bottom) {
          Text(book.title)
            .font(.caption2)
            .lineLimit(3)
            .multilineTextAlignment(.center)
            .padding(6)
        }
    }
  }
}

// MARK: - Small Widget
struct SmallReadingView: View {
  let snapshot: WidgetSnapshot
  var body: some View {
    if let book = snapshot.books.first {
      CoverCell(book: book, fitCover: true)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .widgetURL(bookURL(book.hash))
    } else {
      EmptyReadingView(title: snapshot.emptyTitle)
    }
  }
}

// MARK: - Medium/Large Widget (row of up to 3 covers, no header for a clean UI)
struct RowReadingView: View {
  @Environment(\.widgetFamily) private var family
  let snapshot: WidgetSnapshot
  var body: some View {
    if snapshot.books.isEmpty {
      EmptyReadingView(title: snapshot.emptyTitle)
    } else {
      HStack(alignment: .top, spacing: 10) {
        ForEach(snapshot.books.prefix(3)) { book in
          Link(destination: bookURL(book.hash)) {
            CoverCell(book: book, fitCover: snapshot.books.count == 1)
              .frame(maxWidth: .infinity, maxHeight: .infinity)
          }
          .frame(maxWidth: .infinity)
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, verticalPadding)
    }
  }

  // iOS 17+ insets widget content with its own margins. Another 12 pt above
  // and below leaves a medium widget's cells too short for a book cover.
  private var verticalPadding: CGFloat {
    if #available(iOS 17.0, *), family == .systemMedium { return 0 }
    return 12
  }
}

// MARK: - Empty State
struct EmptyReadingView: View {
  let title: String
  var body: some View {
    VStack(spacing: 8) {
      Image(systemName: "books.vertical").font(.title2).foregroundColor(.secondary)
      Text(title).font(.system(size: 12)).foregroundColor(.secondary)
        .multilineTextAlignment(.center)
    }
    .padding(12).frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}
