import AVFoundation

/// Tells an audio file that can't be decoded from one that failed to load.
enum UndecodableAudio {
  /// The file itself is at fault. A lost connection is an NSURLErrorDomain error;
  /// a file type or codec AVPlayer doesn't know is an unknown error over the audio
  /// file status that says so.
  static func isCause(of error: Error?) -> Bool {
    guard let error = error as NSError?, error.domain == AVFoundationErrorDomain else {
      return false
    }
    switch AVError.Code(rawValue: error.code) {
    case .fileFormatNotRecognized, .fileFailedToParse, .failedToParse, .decoderNotFound,
      .decodeFailed:
      return true
    default:
      let status = (error.userInfo[NSUnderlyingErrorKey] as? NSError)?.code
      return status == Int(kAudioFileUnsupportedFileTypeError)
        || status == Int(kAudioFileUnsupportedDataFormatError)
    }
  }

  /// AVPlayer calls an item ready whose codec it can't decode, and runs through
  /// it in silence, without an error. Only its audio tracks say so.
  static func isIn(_ item: AVPlayerItem) -> Bool {
    let audio = item.tracks.compactMap { $0.assetTrack }.filter { $0.mediaType == .audio }
    return !audio.isEmpty && !audio.contains { $0.isDecodable }
  }
}
