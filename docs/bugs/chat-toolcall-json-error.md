# Bug: chat shows raw "Unterminated string in JSON" and asks clarifying questions only

- Current: after "規劃5天牛絞肉便當並新增食材" the app shows a raw JSON parse error bubble; an earlier try only asked clarifying questions.
- Expected: friendly retryable message; the assistant assumes defaults, plans, and adds ingredients via tools.
- Severity: high (core chat flow).
