---
type: Attested Computation
title: Revenue
tags: finance, revenue
runtime: bigquery
computation: references/rev.sql
executor: { resource: references/run.md, receipt: [job_id] }
sources:
  - { resource: metrics/gross-margin.md, title: Margin }
  - { resource: "all queries in BigQuery project X" }
  - { resource: "https://example.com/policy" }
---

# Revenue
