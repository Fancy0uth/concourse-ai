// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "LiveGuest",
    platforms: [.iOS(.v15)],
    products: [.library(name: "LiveGuest", targets: ["LiveGuest"])],
    targets: [
        .target(name: "LiveGuest"),
        .testTarget(name: "LiveGuestTests", dependencies: ["LiveGuest"])
    ]
)
