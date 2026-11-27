'use strict';

/**
 * Controlled vocabularies for the Restoration form.
 *
 * Taken verbatim from the "Lookup Lists" sheet of
 * Docs/Post_Flood_Rabi_Livestock_Fishery_Data_Collection.xlsx, so the app offers
 * exactly what the field template offers and an export lines up with it.
 *
 * Served to the client over /api/restoration/lookups and used by the API to
 * validate submissions, so both sides read one definition.
 */
const LOOKUPS = {
  // Not from the workbook — the sheet left Primary Occupation as free text,
  // which made it useless for grouping. These are the categories ASRLM asked
  // for, so plans can be counted by occupation.
  primary_occupation: [
    'Agriculture',
    'Fishery',
  ],
  land_damage_type: [
    'Fully Unusable',
    'Silt Deposited',
    'Sand Cast',
    'Waterlogged',
    'Usable with Treatment',
  ],
  // Shown on the form as "Seed Required" — same column, same Yes/No values,
  // only the on-screen label changed.
  seed_stock_available: ['Yes', 'No'],
  shed_shelter_damage: ['Fully Damaged', 'Partially Damaged', 'None'],
  pond_damage_type: [
    'Embankment Breach',
    'Siltation',
    'Fish Escape',
    'Contamination',
    'None',
  ],
  // The unit Restocking Quantity - Fishery is recorded in. Replaces a rupee
  // estimate (fishery_restocking_cost, dropped by migration 035) with a
  // physical quantity, which is what ASRLM asked this figure to track instead.
  fishery_restocking_unit: ['Unit', 'Kg'],
  // source_of_relief, priority_need and scheme_linkage — sections E and F —
  // were retired from the form and are gone from the table entirely
  // (migration 035); their lookup lists are gone with them.
};

/** True when `value` is one of the allowed options for `field`. */
function isValidLookup(field, value) {
  const list = LOOKUPS[field];
  return Array.isArray(list) && list.includes(value);
}

module.exports = { LOOKUPS, isValidLookup };
