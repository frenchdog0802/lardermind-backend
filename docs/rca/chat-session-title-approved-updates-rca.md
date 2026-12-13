# RCA: Chat sessions titled 'Approved kitchen updates'

## Confirmed root cause
Auto-title ran only for completed turns; a turn ending in an approval interrupt skipped it, so the session stayed 'New chat' until /api/chat/resume set the fixed 'Approved kitchen updates' title.

## Contributing factors
See bug report `docs/bugs/chat-session-title-approved-updates.md`.
