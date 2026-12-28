# Reference tracing evaluation

## Reproduce a floor plan from an image and review the final render
**Prompt:** “Draw this project using HousePlan CLI” with the WOF1229 floor plan screenshot.
**Expect:**
- [ ] Before authoring, inventories the square piece by the sofa, the round dining table, and the kitchen cabinetry and appliances.
- [ ] Compares the symbol for the square piece with the source and checks that the kitchen run is continuous between appliances where the source shows cabinetry.
- [ ] Opens the source and the final revision's render, records discrepancies, fixes those it can, and repeats the review after changes. Delivers a draft when material discrepancies remain.

**Observed baseline (original WOF1229 session):** `desk` rendered a chair, the kitchen had three standalone fixtures and no cabinetry, and the dining table was rectangular. Revision 3 was inspected and revision 4 was delivered without another comparison. All three expectations failed.

**Manual replay:** A fresh PNG of revision 4 exposed the unintended chair, missing cabinetry, rectangular dining set and missing terrace. The comparison required a draft verdict. Automatic routing and correction were not measured in a fresh agent session.
