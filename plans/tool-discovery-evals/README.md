# Tool discovery evals

**Resume here:** The offline fixture and mocked Codex wire checks pass. To unblock the real pilot, first prove a supported, single-route managed AI Accounts bridge preserves quota admission and rejects retry/failover at the wire boundary. Do not run on a raw adapter. Send the evidence and limits to the maintainer for approval before the first request.

| Milestone                                                                                   | State                                                                                      |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Set up a managed workspace on current upstream (`cd76f7b6ff2099d8881a0c70d166a4c99d185da5`) | Done                                                                                       |
| Freeze 12 anonymized scenarios, public schema fixture, oracles and paired arms              | Done                                                                                       |
| Dry-run both comparators and prove requested wire controls                                  | Done, offline only: 24 scripted case/arm runs plus safety and mocked HTTP checks           |
| Parent reviews preflight and authorizes first request                                       | Pending managed quota and routing proof                                                    |
| Run one paired real pass and commit a redacted receipt                                      | Blocked; no paid dispatch path in this revision. Record only the redacted offline receipt. |
| Publish draft PR, no merge or live deployment                                               | Pending                                                                                    |

Scope: `tool-search/evals`, optional compatible eval dev dependency, and the plan/reference documentation. No changes to the neighboring mechanical Code Mode benchmark or live DSH. Request: [Alex’s Discord message](https://discord.com/channels/174169014568878080/1568259562199457932/1576624168303329573).
