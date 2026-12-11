import Foundation

@main struct TimingChecks {
    static func main() throws {
        var timer = NativeTiming()
        timer.begin(at: 1); timer.finish(at: 1.02)
        timer.begin(at: 1.25); timer.finish(at: 1.45)
        precondition(timer.count == 2)
        precondition(abs(timer.gapMs - 250) < 1e-8)
        precondition(abs(timer.durationMs - 200) < 1e-8)
        timer.begin(at: 1.466); timer.finish(at: 1.467)
        precondition(abs(timer.maxGapMs - 250) < 1e-8)
        precondition(abs(timer.maxDurationMs - 200) < 1e-8)
        precondition(abs(timer.durationMs - 1) < 1e-8)
        timer.finish(at: 100)
        precondition(abs(timer.durationMs - 1) < 1e-8, "a repeated finish cannot invent a stall")
        _ = try JSONSerialization.data(withJSONObject: timer.report)
        timer = NativeTiming()
        timer.begin(at: 50); timer.finish(at: 50.01)
        precondition(timer.count == 1 && timer.maxGapMs == 0, "new acquisition session resets history")
        print("Native timing checks passed")
    }
}
