// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ComputerUseHelper",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "ComputerUseCore", targets: ["ComputerUseCore"]),
        .executable(name: "ComputerUseHelper", targets: ["ComputerUseHelper"]),
    ],
    targets: [
        .target(
            name: "ComputerUseCore",
            path: "Sources/ComputerUseCore"
        ),
        .executableTarget(
            name: "ComputerUseHelper",
            dependencies: ["ComputerUseCore"],
            path: "Sources/ComputerUseHelper"
        ),
        .testTarget(
            name: "ComputerUseCoreTests",
            dependencies: ["ComputerUseCore"],
            path: "Tests/ComputerUseCoreTests"
        ),
    ]
)
