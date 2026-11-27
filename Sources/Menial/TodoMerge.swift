// SPDX-FileCopyrightText: 2026 Christopher De Nicolo
//
// SPDX-License-Identifier: MIT

import Foundation

/// A three-way merge of todo files that works todo by todo instead of line by line.
/// The serializer rewrites the whole file and moves todos around (into "## Done", or
/// by priority), so git's line merge would see conflicts in edits that don't collide.
///
/// git calls it as a merge driver (`Menial --merge-todos %O %A %B`). The web app has
/// the same merge in web/shared/merge.ts; both must give the same result for the
/// vectors in web/test/vectors/merge.
///
/// During `pull --rebase`, current (%A) is the upstream and other (%B) is the local
/// commit being replayed, so other is the newer edit and wins when both sides changed
/// the same field.
enum TodoMerge {
    /// Name of the merge driver in `.gitattributes` and git's config.
    static let driverName = "menial-todos"

    /// `Menial --merge-todos <base> <current> <other>`: writes the merge into `current`.
    /// Exit code 1 lets git fall back to a normal conflict.
    static func runDriver(_ args: [String]) -> Int32 {
        guard args.count == 3 else {
            FileHandle.standardError.write(Data("usage: Menial --merge-todos <base> <current> <other>\n".utf8))
            return 2
        }
        do {
            let read = { (path: String) in try String(contentsOfFile: path, encoding: .utf8) }
            guard let merged = merge(base: try read(args[0]), current: try read(args[1]), other: try read(args[2])) else {
                return 1
            }
            try merged.write(toFile: args[1], atomically: true, encoding: .utf8)
            return 0
        } catch {
            FileHandle.standardError.write(Data("merge-todos: \(error.localizedDescription)\n".utf8))
            return 1
        }
    }

    /// The merged file, or nil when an input doesn't look like a todo file.
    static func merge(base: String, current: String, other: String) -> String? {
        guard [base, current, other].allSatisfy(parsesSanely) else { return nil }
        let O = MarkdownCodec.parse(base)
        let A = MarkdownCodec.parse(current)
        let B = MarkdownCodec.parse(other)

        let oa = pair(O, A, key: \.text, same: sameTodo)
        let ob = pair(O, B, key: \.text, same: sameTodo)
        let aBase = invert(oa)
        let bBase = invert(ob)

        // Todos added on both sides with the same title are one todo.
        let aNew = A.indices.filter { aBase[$0] == nil }
        let bNew = B.indices.filter { bBase[$0] == nil }
        let newPairs = pair(aNew.map { A[$0] }, bNew.map { B[$0] }, key: \.text, same: sameTodo)
        var bNewToA: [Int: Int] = [:]
        for (ai, bi) in newPairs { bNewToA[bNew[bi]] = aNew[ai] }
        let aNewPaired = Set(newPairs.keys.map { aNew[$0] })

        var result: [TodoItem] = []
        for (j, b) in B.enumerated() {
            if let oi = bBase[j] {
                let o = O[oi]
                if let ai = oa[oi] {
                    result.append(mergeTodo(o, A[ai], b))
                } else if !sameTodo(o, b) {
                    result.append(b)  // deleted in current, but changed in other: keep
                }
            } else if let ai = bNewToA[j] {
                result.append(mergeTodo(TodoItem(text: b.text), A[ai], b))
            } else {
                result.append(b)
            }
        }

        var top: [TodoItem] = []
        for (i, a) in A.enumerated() {
            if let oi = aBase[i] {
                // Deleted in other, but changed in current: keep.
                if ob[oi] == nil, !sameTodo(O[oi], a) { result.append(a) }
            } else if !aNewPaired.contains(i) {
                top.append(a)  // new todos go to the top, as Menial adds them
            }
        }
        return MarkdownCodec.serialize(top + result)
    }

    /// False for text with task lines that parse to no todos at all, e.g. a mangled file.
    private static func parsesSanely(_ text: String) -> Bool {
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return true }
        if !MarkdownCodec.parse(text).isEmpty { return true }
        return text.range(of: #"(?m)^\s*[-*+]\s+\[[ xX]\]"#, options: .regularExpression) == nil
    }

    private static func pick<T: Equatable>(_ o: T, _ a: T, _ b: T) -> T { b != o ? b : a }

    private static func mergeTodo(_ o: TodoItem, _ a: TodoItem, _ b: TodoItem) -> TodoItem {
        var item = b
        item.isDone = pick(o.isDone, a.isDone, b.isDone)
        item.priority = pick(o.priority, a.priority, b.priority)
        item.reminder = pick(o.reminder, a.reminder, b.reminder)
        if a.notes == o.notes {
            item.notes = b.notes
        } else if b.notes == o.notes || a.notes == b.notes {
            item.notes = a.notes
        } else {
            item.notes = b.notes + "\n\n" + a.notes
        }
        item.subtasks = mergeList(o.subtasks, a.subtasks, b.subtasks, key: \.text, same: sameSubtask) { x, y, z in
            var merged = z
            merged.isDone = pick(x.isDone, y.isDone, z.isDone)
            return merged
        }
        item.images = mergeList(o.images, a.images, b.images, key: { $0 }, same: ==) { _, _, z in z }
        item.attachments = mergeList(o.attachments, a.attachments, b.attachments, key: \.path, same: ==) { x, y, z in
            Attachment(name: pick(x.name, y.name, z.name), path: z.path)
        }
        return item
    }

    /// Three-way merge of a list such as subtasks: additions from both sides are kept,
    /// removals apply unless the other side changed the entry. Order follows `b`, with
    /// `a`'s additions appended.
    private static func mergeList<T>(
        _ o: [T], _ a: [T], _ b: [T], key: (T) -> String, same: (T, T) -> Bool, merge: (T, T, T) -> T
    ) -> [T] {
        let oa = pair(o, a, key: key, same: same)
        let ob = pair(o, b, key: key, same: same)
        let aBase = invert(oa)
        let bBase = invert(ob)
        let aNew = a.indices.filter { aBase[$0] == nil }
        let bNew = b.indices.filter { bBase[$0] == nil }
        let newPairs = pair(aNew.map { a[$0] }, bNew.map { b[$0] }, key: key, same: same)
        let aNewPaired = Set(newPairs.keys.map { aNew[$0] })

        var out: [T] = []
        for (j, y) in b.enumerated() {
            guard let oi = bBase[j] else {
                out.append(y)
                continue
            }
            if let ai = oa[oi] {
                out.append(merge(o[oi], a[ai], y))
            } else if !same(o[oi], y) {
                out.append(y)
            }
        }
        for (i, x) in a.enumerated() {
            if let oi = aBase[i] {
                if ob[oi] == nil, !same(o[oi], x) { out.append(x) }
            } else if !aNewPaired.contains(i) {
                out.append(x)
            }
        }
        return out
    }

    /// Matches entries of `xs` to entries of `ys` with the same key: equal entries
    /// first, then the rest in order. Returns index in xs → index in ys.
    private static func pair<T>(_ xs: [T], _ ys: [T], key: (T) -> String, same: (T, T) -> Bool) -> [Int: Int] {
        var result: [Int: Int] = [:]
        var used = Set<Int>()
        var groups: [String: [Int]] = [:]
        for (j, y) in ys.enumerated() { groups[key(y), default: []].append(j) }
        for exact in [true, false] {
            for (i, x) in xs.enumerated() where result[i] == nil {
                let match = groups[key(x), default: []].first { j in
                    !used.contains(j) && (!exact || same(x, ys[j]))
                }
                guard let j = match else { continue }
                result[i] = j
                used.insert(j)
            }
        }
        return result
    }

    private static func invert(_ map: [Int: Int]) -> [Int: Int] {
        Dictionary(uniqueKeysWithValues: map.map { ($0.value, $0.key) })
    }

    private static func sameSubtask(_ x: Subtask, _ y: Subtask) -> Bool {
        x.text == y.text && x.isDone == y.isDone
    }

    /// Equal in everything that is written to the file.
    private static func sameTodo(_ x: TodoItem, _ y: TodoItem) -> Bool {
        x.text == y.text && x.isDone == y.isDone && x.priority == y.priority && x.reminder == y.reminder
            && x.notes == y.notes && x.images == y.images && x.attachments == y.attachments
            && x.subtasks.count == y.subtasks.count && zip(x.subtasks, y.subtasks).allSatisfy(sameSubtask)
    }
}
