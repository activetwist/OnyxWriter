---
type: note
title: Forms
---

# Forms

Relative [rel](ok.md), root-relative [root](/ok.md), titled [titled](ok.md "A title"),
fragment [frag](ok.md#section), percent [pct](my%20concept.md), angle [angle](<my concept.md>),
parens [paren](ok.md) and a broken [gone](/missing.md).

References: full [full][r1], collapsed [r2][], shortcut [r3], undefined [nope][missing], case [CASE][R1].

Footnote claim.[^f] Image ![img](ok.md) is not a link. Escaped \[not](ok.md) is not a link.

Wikilink [[ok]] is not a link. Code span `[code](/code-span.md)` and `[[code-wiki]]` are not links.
External [ext](https://example.com/x.md) and scheme [urn](urn:isbn:1).

```markdown
[fenced](/fenced.md) and [[fenced-wiki]]
[fdef]: /fenced-definition.md
```

    [indented](/indented.md)

- List item [listed](ok.md)
    - Nested item [nested](/ok.md)

[r1]: ok.md
[r2]: </my concept.md> "Angle definition"
[r3]: /sub/sibling.md
[^f]: A footnote, not a link definition.
