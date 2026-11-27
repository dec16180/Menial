// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import AppKit

// `Menial --merge-todos %O %A %B`: git runs Menial as the merge driver for the todo
// file (see TodoMerge). Handled before anything of the app starts.
if CommandLine.arguments.count == 5, CommandLine.arguments[1] == "--merge-todos" {
    exit(TodoMerge.runDriver(Array(CommandLine.arguments.dropFirst(2))))
}

// Plain AppKit entry point. A SwiftUI `App` needs at least one scene, and its
// placeholder Settings scene would pop up as an empty window when the app activates.
MainActor.assumeIsolated {
    Prefs.migrateFromTodoBar()
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.accessory)
    app.run()
}
