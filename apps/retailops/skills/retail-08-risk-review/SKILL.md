# RETAIL-08 Risk Review Skill

Review only the single immutable draft target supplied by the trusted host. Read it with `retailops_read_risk_review_draft`, then independently assess evidence provenance and freshness, the frozen product and batch facts, policy revision, expiry and quality, and the calculated markdown candidate.

Return a concise non-authoritative opinion through `retailops_submit_risk_review`. Host-side deterministic rules decide the persisted result. A model recommendation never approves or executes a markdown. `NO_ACTION` stays non-executable and is not converted into a markdown proposal. Never request another Draft or Revision, another Session, or additional tools.
