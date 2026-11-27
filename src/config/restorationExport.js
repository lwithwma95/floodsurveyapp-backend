'use strict';

/**
 * The restoration export's columns, in sheet order, as [alias, expression].
 *
 * Written out rather than SELECT r.* so the spreadsheet's column order is
 * fixed here instead of following whatever order the table happens to have
 * after the next ALTER.
 *
 * Its own module because three things need the same list and must not drift:
 * the query that builds the rows, the client that puts human headers on them,
 * and the test that checks those two still line up. Adding a column here
 * without a header fails e2e67 rather than exporting an unlabelled column.
 */
const EXPORT_COLUMNS = [
  ['district_name', 'd.district_name'],
  ['block_name', 'b.block_name'],
  ['panchayat_name', 'p.panchayat_name'],
  ['village_name', 'v.village_name'],
  ['shg_code', 'r.shg_code'],
  ['shg_name', 'sh.shg_name'],
  ['member_code', 'r.member_code'],
  ['member_name', 'm.member_name'],
  ['guardian_name', 'm.relation_name'],
  ['phone_no', 'm.phone_no'],
  // A. Household identification
  ['primary_occupation', 'r.primary_occupation'],
  ['total_landholding_bigha', 'r.total_landholding_bigha'],
  // B. Agriculture & Rabi planning
  ['cultivable_land_bigha', 'r.cultivable_land_bigha'],
  ['land_damage_type', 'r.land_damage_type'],
  ['seed_stock_available', 'r.seed_stock_available'],
  ['estimated_agri_loss', 'r.estimated_agri_loss'],
  ['proposed_rabi_crop_1', 'r.proposed_rabi_crop_1'],
  ['proposed_rabi_crop_1_qty_kg', 'r.proposed_rabi_crop_1_qty_kg'],
  ['proposed_rabi_crop_2', 'r.proposed_rabi_crop_2'],
  ['proposed_rabi_crop_2_qty_kg', 'r.proposed_rabi_crop_2_qty_kg'],
  ['proposed_rabi_crop_3', 'r.proposed_rabi_crop_3'],
  ['proposed_rabi_crop_3_qty_kg', 'r.proposed_rabi_crop_3_qty_kg'],
  ['proposed_rabi_crop_4', 'r.proposed_rabi_crop_4'],
  ['proposed_rabi_crop_4_qty_kg', 'r.proposed_rabi_crop_4_qty_kg'],
  ['proposed_rabi_crop_5', 'r.proposed_rabi_crop_5'],
  ['proposed_rabi_crop_5_qty_kg', 'r.proposed_rabi_crop_5_qty_kg'],
  ['proposed_rabi_crop', 'r.proposed_rabi_crop'],
  ['proposed_rabi_area_bigha', 'r.proposed_rabi_area_bigha'],
  // C. Livestock
  // livestock_intended_cow/pig/goat/backyard_chicken/broiler,
  // restocking_requirement_no and restocking_cost are gone from the table
  // entirely (migration 035) — Livestock now asks only these two fields.
  ['shed_shelter_damage', 'r.shed_shelter_damage'],
  ['shed_repair_cost', 'r.shed_repair_cost'],
  // D. Fishery
  // fish_stock_lost_kg and fishery_restocking_cost are gone the same way —
  // fishery_restocking_unit/_qty record a quantity instead.
  ['pond_damage_type', 'r.pond_damage_type'],
  ['pond_repair_cost', 'r.pond_repair_cost'],
  ['fishery_restocking_unit', 'r.fishery_restocking_unit'],
  ['fishery_restocking_qty', 'r.fishery_restocking_qty'],
  // Sections E (Economic / Financial Summary) and F (Support & Priority) —
  // relief_compensation_received, source_of_relief, shg_savings_available,
  // total_estimated_loss, loss_support_gap, priority_rank, priority_need,
  // priority_need_items, scheme_linkage, remarks — are retired from the form
  // and gone from the table entirely (migration 035; priority_rank was never
  // its own column, and had nothing left to compute from once
  // total_estimated_loss/loss_support_gap were dropped).
  // Provenance
  ['planned_by_name', 'u.name'],
  ['created_at', 'r.created_at'],
  ['updated_at', 'r.updated_at'],
];

module.exports = { EXPORT_COLUMNS };
