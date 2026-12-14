# Bug: Chat sessions titled 'Approved kitchen updates'

Status: Resolved (round 7, branch feat/slim-system-prompt)
Severity: Minor

## Current behavior
Recents show several chats titled 'Approved kitchen updates'.

## Expected behavior
Title comes from the first user message (~40 chars) and is never replaced by the approval title.

## Reproduction
Send a message that needs approval, approve it.
