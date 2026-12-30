// The Mac's on-device speech recognition, for dictation (ADR 0034). The app runs one of these per
// dictation (src/main/speech.ts):
//
//   cuadrilla-speech '["words", "to expect"]'
//
// stdin is the microphone as 16 kHz 16-bit mono PCM, and its end is the end of the dictation.
// stdout is one JSON object a line:
//
//   {"type":"ready"}                              it listens
//   {"type":"text","text":"…","ended":false}      the utterance so far; `ended` once it is whole
//   {"type":"next"}                               what follows is a new utterance
//   {"type":"done"}                               the last words were sent
//   {"type":"failed","why":"denied|language|error","message":"…"}
//
// Nothing goes to the network: a request that can't be recognized on this Mac is refused.

import AVFoundation
import Foundation
import Speech

func tell(_ message: [String: Any]) {
  guard var line = try? JSONSerialization.data(withJSONObject: message) else { return }
  line.append(0x0A)
  FileHandle.standardOutput.write(line)
}

func fail(_ why: String, _ message: String = "") -> Never {
  tell(["type": "failed", "why": why, "message": message])
  exit(1)
}

/// The recognizer for the user's language that works on this Mac alone, if there is one: for their
/// own region, else for another region of the same language.
func onDeviceRecognizer() -> SFSpeechRecognizer? {
  let preferred = Locale.preferredLanguages.first ?? Locale.current.identifier
  let language = Locale(identifier: preferred).languageCode
  let sameLanguage = SFSpeechRecognizer.supportedLocales()
    .filter { $0.languageCode == language }
    .sorted { $0.identifier < $1.identifier }
  for locale in [Locale(identifier: preferred)] + sameLanguage {
    if let recognizer = SFSpeechRecognizer(locale: locale), recognizer.supportsOnDeviceRecognition {
      return recognizer
    }
  }
  return nil
}

/// One dictation, on the main queue. Apple ends a recognition by itself after some silence, so a
/// dictation is as many of them, one after another, as it takes.
final class Dictation {
  private let recognizer: SFSpeechRecognizer
  private let hints: [String]
  private let format = AVAudioFormat(
    commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
  private var request = SFSpeechAudioBufferRecognitionRequest()
  private var task: SFSpeechRecognitionTask?
  private var generation = 0
  private var startedAt = Date()
  private var stopping = false
  /// Recognitions in a row that failed as soon as they started.
  private var failures = 0

  init(recognizer: SFSpeechRecognizer, hints: [String]) {
    self.recognizer = recognizer
    self.hints = hints
  }

  func listen() {
    generation += 1
    let current = generation
    startedAt = Date()
    request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = true
    request.taskHint = .dictation
    request.contextualStrings = hints
    if #available(macOS 13, *) { request.addsPunctuation = true }
    task = recognizer.recognitionTask(with: request) { [weak self] result, error in
      guard let self = self, self.generation == current else { return }
      if let result = result {
        // The metadata comes with an utterance's last result: the next one may start from nothing.
        let ended = result.isFinal || result.speechRecognitionMetadata != nil
        tell(["type": "text", "text": result.bestTranscription.formattedString, "ended": ended])
        if result.isFinal { return self.finished(nil) }
      }
      if let error = error { self.finished(error) }
    }
  }

  func hear(_ pcm: Data) {
    let count = pcm.count / 2
    guard count > 0,
      let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
      let samples = buffer.floatChannelData?[0]
    else { return }
    buffer.frameLength = AVAudioFrameCount(count)
    pcm.withUnsafeBytes { bytes in
      for at in 0..<count {
        let sample = Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: at * 2, as: Int16.self))
        samples[at] = Float(sample) / 32768
      }
    }
    request.append(buffer)
  }

  func stop() {
    stopping = true
    request.endAudio()
  }

  private func finished(_ error: Error?) {
    if stopping {
      tell(["type": "done"])
      exit(0)
    }
    // 1110 is "no speech detected": a pause. Another error may pass, but not when it keeps coming.
    if let error = error as NSError?, error.code != 1110, Date().timeIntervalSince(startedAt) < 1 {
      failures += 1
      if failures == 3 { fail("error", error.localizedDescription) }
    } else {
      failures = 0
    }
    tell(["type": "next"])
    listen()
  }
}

/// Reads stdin until it ends, passing whole samples to the main queue in order.
func readAudio(into dictation: Dictation) {
  Thread.detachNewThread {
    var odd = Data()
    while true {
      let chunk = FileHandle.standardInput.availableData
      if chunk.isEmpty { break }
      let all = odd + chunk
      let whole = all.count - all.count % 2
      let pcm = Data(all.prefix(whole))
      odd = Data(all.suffix(all.count - whole))
      DispatchQueue.main.async { dictation.hear(pcm) }
    }
    DispatchQueue.main.async { dictation.stop() }
  }
}

let hints =
  CommandLine.arguments.dropFirst().first
  .flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String] } ?? []

SFSpeechRecognizer.requestAuthorization { status in
  DispatchQueue.main.async {
    guard status == .authorized else { fail("denied") }
    guard let recognizer = onDeviceRecognizer() else { fail("language") }
    let dictation = Dictation(recognizer: recognizer, hints: hints)
    dictation.listen()
    readAudio(into: dictation)
    tell(["type": "ready"])
  }
}
dispatchMain()
