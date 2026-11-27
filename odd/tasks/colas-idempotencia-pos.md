# colas-idempotencia-pos

Base: 55fac63 (develop). Branch: fix/colas-idempotencia-pos. Engram mirror: pending (server failed to connect).

## Specs
- S1: "revisa los nuevos cambios que tenemos en el local y revisa que haria falta" (pending local changes: queue claims fail closed, Redis Pub/Sub handshake).
- S2: A disconnected client must not release the in-flight idempotency lock while the handler is still running ("Sí, corrígelos").
- S3: A promotion already applied by Mesas to the kitchen price must not be applied twice in the POS ("Sí, corrígelos").
- S4: Saved services must not reappear when the order has no live items left ("Sí, corrígelos").
- S5: A manual discount covers only the units the cashier discounted ("Sí, corrígelos").

## Tasks
| ID | Spec | Route | Status | Commit / evidence |
|----|------|-------|--------|-------------------|
| T1 | S1 | inline | done | c724ea1; related tests 1125/1125 before commit |
| T2 | S2 | inline | done | e854a3e; RED 1 failed, GREEN 9/9 |
| T3 | S3, S4, S5 | inline | done | 1dfd9de; RED 6/6 failed, GREEN 6/6 |
| T4 | all | inline | done | npm test 2047/2047 (163 suites), eslint exit 0 on changed files; Playwright and browser check not run |

## Log
- L1: "revisa los nuevos cambios que tenemos en el local y revisa que haria falta"
- L2: "Sí, corrígelos" (answer to the four findings, including the proposed S5 rule)
