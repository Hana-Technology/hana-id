### D536. Parallel requests in a session with no record are serialised, so the daily limits bind
- Date 2026-11-09 · Status: confirmed by the user 2026-11-09 · Built on `feat/hana-home-h5` (`withConsent`, `Session.consentQueue`) · Found by H5's security review; predates H5
- Decision: `withConsent`'s path with no record or lock (`'none'` mode, or no storage) runs one at a time per session. Before, parallel covered requests each read the counters before the previous write, so all signed and the count rose by one, past `perDayCount` and `maxValueWeiPerDay`.
- Options: (a) an in-memory queue per session; (b) the per-app Web Lock here too. **Recommendation: (a):** it adds no dependency to a mode that has never needed the lock.

