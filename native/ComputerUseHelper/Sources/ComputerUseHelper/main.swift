import Foundation
import AppKit
import ComputerUseCore

@main
struct HelperMain {
    private static func argument(_ name: String, in args: [String]) -> String? {
        guard let index = args.firstIndex(of: name), index + 1 < args.count else { return nil }
        return args[index + 1]
    }

    @MainActor
    static func main() {
        let args = CommandLine.arguments
        guard let socketPath = argument("--socket", in: args),
              let tokenFile = argument("--token-file", in: args) else {
            fputs("usage: ComputerUseHelper --socket <path> --token-file <path>\n", stderr)
            exit(2)
        }

        let token: String
        do {
            token = try String(contentsOfFile: tokenFile, encoding: .utf8)
                .trimmingCharacters(in: .whitespacesAndNewlines)
        } catch {
            fputs("ComputerUseHelper: could not read token file \(tokenFile): \(error.localizedDescription)\n", stderr)
            exit(2)
        }
        guard !token.isEmpty else {
            fputs("ComputerUseHelper: token file is empty\n", stderr)
            exit(2)
        }

        let application = NSApplication.shared
        application.setActivationPolicy(.accessory)

        let service = HelperService()
        let server: SocketServer
        do {
            server = SocketServer(socketPath: socketPath, token: token) { method, params in
                await service.handle(method: method, params: params)
            }
            try server.start()
        } catch {
            fputs("ComputerUseHelper: could not start socket server: \(error.localizedDescription)\n", stderr)
            exit(1)
        }

        service.onShutdown = {
            server.stop()
            DispatchQueue.main.async {
                NSApplication.shared.terminate(nil)
            }
        }

        signal(SIGTERM, SIG_IGN)
        signal(SIGINT, SIG_IGN)
        let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        termSource.setEventHandler {
            server.stop()
            NSApplication.shared.terminate(nil)
        }
        termSource.resume()
        let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
        intSource.setEventHandler {
            server.stop()
            NSApplication.shared.terminate(nil)
        }
        intSource.resume()

        withExtendedLifetime((termSource, intSource)) {
            application.run()
        }
    }
}
