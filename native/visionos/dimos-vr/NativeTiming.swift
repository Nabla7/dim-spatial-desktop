import Foundation

/// Bounded, monotonic diagnostics. It neither schedules work nor changes expiry.
struct NativeTiming {
    private(set) var count = 0
    private(set) var gapMs = 0.0
    private(set) var maxGapMs = 0.0
    private(set) var durationMs = 0.0
    private(set) var maxDurationMs = 0.0
    private var previous: TimeInterval?
    private var started: TimeInterval?

    mutating func begin(at now: TimeInterval) {
        if let previous { gapMs = max(0, now - previous) * 1000 }
        maxGapMs = max(maxGapMs, gapMs)
        count += 1; previous = now; started = now
    }

    mutating func finish(at now: TimeInterval) {
        guard let started else { return }
        durationMs = max(0, now - started) * 1000
        maxDurationMs = max(maxDurationMs, durationMs)
        self.started = nil
    }

    var report: [String: Any] {
        ["count": count, "gapMs": gapMs, "maxGapMs": maxGapMs,
         "durationMs": durationMs, "maxDurationMs": maxDurationMs]
    }
}
