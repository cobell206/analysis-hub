# Benchmark scripts from the solver study

The scripts behind docs/thermal-solver.md, kept so its numbers can be regenerated. They are the study's working
scripts (Python with NumPy and SciPy; `props.py` needs CoolProp), not part of the app.

| Script | Produces |
| --- | --- |
| `blmarch.py` | The boundary-layer marching solution for developing laminar flow between parallel plates: the §5.1 A5 table (mean Nu against x*, T and H walls) and the f_app·Re benchmark. |
| `fitnu.py` | The refit of the laminar composite's blending exponents (§4.4.1) against that table. |
| `props.py` | The coolant property fits (§4.5.1) against CoolProp. |
