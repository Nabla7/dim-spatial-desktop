import Foundation
import Security

/// A development-only trust anchor for this Desktop, never an accept-all TLS handler.
enum DesktopCertificate {
    static func trusted(_ offered: SecTrust, host: String, certificateData: Data,
                        reportFailure: (String) -> Void = { _ in }) -> SecTrust? {
        guard let chain = SecTrustCopyCertificateChain(offered) as? [SecCertificate],
              let leaf = chain.first,
              SecCertificateCopyData(leaf) as Data == certificateData,
              let certificate = SecCertificateCreateWithData(nil, certificateData as CFData) else {
            reportFailure("The offered certificate does not match the bundled Desktop certificate."); return nil
        }
        var evaluated: SecTrust?
        let policy = SecPolicyCreateSSL(true, host as CFString)
        guard SecTrustCreateWithCertificates(leaf, policy, &evaluated) == errSecSuccess,
              let evaluated,
              SecTrustSetAnchorCertificates(evaluated, [certificate] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(evaluated, true) == errSecSuccess else {
            reportFailure("Could not construct the Desktop certificate trust policy."); return nil
        }
        SecTrustSetNetworkFetchAllowed(evaluated, false)
        // SSL policy still checks the requested hostname, certificate dates and key usage.
        var error: CFError?
        guard SecTrustEvaluateWithError(evaluated, &error) else {
            reportFailure(error.map { CFErrorCopyDescription($0) as String } ?? "Desktop certificate validation failed.")
            return nil
        }
        return evaluated
    }
}
