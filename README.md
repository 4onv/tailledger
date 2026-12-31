# TailLedger

**Would your compressor's P90 power still be below the limit if every failed simulation converged?** Review a Monte Carlo CSV locally, export the run IDs that need attention and merge their results without overwriting good draws.

[Open the worksheet](https://4onv.github.io/tailledger/) · [Save the offline HTML](https://github.com/4onv/tailledger/releases/latest/download/index.html) · [Synthetic batch](demo.csv) · [Reruns](resolved.csv)

![Synthetic compressor power review with an open upper bound and three unresolved draws](preview.png)

## Try the reversal

The synthetic batch has 20 draws. C04 failed with a stale value, C11 returned NaN despite an OK status and C20 timed out. Dropping them gives a P90 of **4,340 kW**. The target requires 18 draws at or below 4,500 kW. Only 16 are confirmed.

Select **Apply demo reruns**. Two recovered draws exceed the limit. The complete P90 is **4,510 kW**. Select P50 to see why the median still meets the same limit.

The browser reads local data in memory. No account, upload, server or dependencies. The release HTML includes the calculation code. In a checkout, open `index.html` beside `tail.js`.

## Recover missing run IDs

In **Import CSV**, paste a planned ID list alongside the original batch. For the CLI use `node tail.js runs.csv --limit=4500 --manifest=plan.csv --queue`. The synthetic example below assumes only A01 and A03 were exported.

```csv
run_id
A01
A02
A03
```

A02 joins the queue with reason `absent`. The denominator is three. Include `A02,ok,4400` under the original metric header in a rerun file to resolve it. The report retains `absentIds` for the original omissions even after recovery. `absent` counts only unnamed slots. The list must contain every exported ID exactly once, may have at most 100,000 entries, and must agree with an explicit planned count. IDs are case sensitive. Loading a new batch file clears the manifest and reruns.

## Bring a study

1. Export one row per equally weighted draw. Keep a stable identifier and a single scalar output with units in its header. Use **Import CSV**, set the upper limit in those units and optionally enter the original planned count.
2. Download the rerun list. Without a manifest, if planned exceeds the row count, use the original manifest to identify absent draws and add them to the original CSV as `missing`. TailLedger cannot infer their IDs.
3. Rerun the **same inputs** with consistent model settings. In **Import CSV**, paste a second table into the reruns box. Include the matching header and only previously unresolved IDs with finite `ok` values. Keep all recovered rows together when applying successive patches.
4. Save the JSON report with your two CSVs for reproducibility. It includes the selected rank, all 100 percentile bounds, counts, unresolved IDs and repaired IDs. It omits individual valid measurements.

```csv
run_id,status,power_kw
C01,ok,3760
C04,failed,4110
C11,ok,NaN
C20,timeout,
```

Use unquoted comma-separated fields, decimal points and `ok`, `failed`, `timeout` or `missing`. Blank outputs and signed NaN, Inf or Infinity on OK rows count as unknown. Other malformed OK values and duplicate IDs stop the review. IDs start with an ASCII letter or digit and may include dots, underscores, colons and hyphens (80 characters max). Metric names start with a letter and allow digits and underscores (64 characters max). Use unique IDs even if two measured values coincide. Limit 100,000 rows per file, 12 million characters and 1 billion planned draws. Browser file picker accepts up to 12 MB.

## Command line

Use Node.js 22 or 24. Download [tail.js](https://github.com/4onv/tailledger/releases/latest/download/tail.js) and the two sample CSVs, or clone the repository.

```sh
node tail.js demo.csv --limit=4500 --percentile=90 --planned=20
node tail.js demo.csv --limit=4500 --queue > rerun.csv
node tail.js demo.csv --limit=4500 --repairs=resolved.csv --check
node --test
```

The third command deliberately exits **1**. With `--check`, only a confirmed within-limit result exits 0. An unresolved or above-limit result exits 1. Invalid input exits 2. Without the gate, valid reports exit 0. The queue contains IDs and reasons, so use the original metric header for the rerun file.

## What the interval means

Sort the finite OK outputs from smallest to largest. For percentile p, use the one-based rank **k = ceil(p × N / 100)** over all N planned draws. Placing all m unknown values below the observations gives observed rank k − m. Placing them above gives rank k. An index outside the observed sample leaves that endpoint open (`null` in JSON). The valid-only column uses the same nearest-rank rule with its own smaller denominator. There is no interpolation.

For a limit L, count results ≤ L. At least k confirms the target. Fewer than k even after adding all unknowns rules it out. Otherwise the decision remains unresolved. The strict exceedance share ranges from known results above L divided by N to that count plus all unknowns divided by N. Decisions use unrounded numbers.

These are empirical bounds on this batch. They cannot predict future draws, diagnose solver failures, certify equipment, or provide confidence intervals. They assume a meaningful scalar exists for every planned draw. Treat physically undefined scenarios separately. Weighted samples, changing models, unit conversions and native simulator files are outside scope. Numeric inputs use JavaScript double precision.

[Research and alternatives](docs/research-2026-12-29.md) · [MIT license](LICENSE)
