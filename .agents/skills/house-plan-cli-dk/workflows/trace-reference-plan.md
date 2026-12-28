# Workflow: Reproduce a floor plan from a reference image

<required_reading>
Read the active CLI's built-in playbook with `house-plan --skill` for authoring, validation, furniture and rendering. Use the active catalog and schema when choosing symbols.
</required_reading>

<process>
1. **Read the source before placing anything.** Identify the floor, orientation and extent. Use visible dimensions to calibrate the footprint and verify both axes when possible. Mark inferred dimensions, unclear symbols and distorted or cropped areas. Compare any separately labeled room areas with the model's corresponding area measure on the first survey after applying the layout.
2. **Inventory the source by room and exterior area.** Record each visible wall or boundary, opening and swing, fixture, furniture item, built-in run and exterior feature within scope. For ambiguous furnishings, record the visible shape, size and position before guessing what the item is. For kitchen cabinetry, trace the full run including corners, returns and sections between appliances. Keep a working list with the source location, modeled item and review status.
3. **Choose and preview symbols.** Search `furniture list --search` where available and check the SVG or PNG appearance of ambiguous choices. Use a simple footprint when the shape is clear but the symbol is uncertain and the renderer can represent it. For a fitted kitchen, account for both the cabinetry and the fixtures. Model them in compatible segments where possible and check the printed outline for gaps. Record visible approximations or unsupported features in the working list.
4. **Review the delivered revision against the source.** After validation, open the fresh render and the original side by side at the same orientation. Review the full footprint, then zoom into each area and reconcile the inventory item by item. Compare presence, position, shape, orientation, opening swings and the continuity of built-ins. Record the revision and the discrepancies found. For HTML-only delivery, use a PNG from the same revision for the comparison. A valid plan can still omit cabinetry or render an unintended chair.
5. **Correct and repeat.** Apply every correctable discrepancy within scope. Regenerate the requested outputs and repeat the comparison after each new revision. If the source is unreadable or a material difference remains, deliver the result as a draft and identify what could not be matched. Report any remaining minor approximations when delivering a completed tracing.
</process>

<success_criteria>
- The final revision passes CLI validation and the reviewer opened both the source and the corresponding render.
- Every in-scope inventory entry is matched or has a documented discrepancy. A material unresolved difference prevents delivery as a completed reproduction.
- The delivered files correspond to the revision that was visually reviewed.
</success_criteria>
