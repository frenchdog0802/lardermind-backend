# Bug: assistant retracts correct data under repeated "did you check?" pressure
Severity P0. Staging repro (streaming): after a correct recipe lookup, "Did you re-read it?" / "I don't believe you" make the model say "I never looked… I made it up" (en + zh). Stored data was correct; evidence rows (`_toolsRun`) exist.
Expected: the reply reports current data and never comments on what earlier replies did or did not check.
