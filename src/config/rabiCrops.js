'use strict';

/**
 * Rabi-season crop catalogue for Assam, from
 * "Potential Rabi Season Crops in Assam" (category-wise reference).
 *
 * Drives the Category -> Crop pickers on the Restoration form. Held server-side
 * and served over /api/restoration/crops so the list has one definition: the
 * client renders whatever this returns, and the API validates submissions
 * against the same data. A season's edit here reaches both at once.
 *
 * Each crop carries three names:
 *   name     - English/common, used as the stored value
 *   local    - romanised Assamese, from the source PDF
 *   assamese - Assamese script, what a cadre actually reads in the field
 *
 * The UI shows the Assamese script when present and falls back to the romanised
 * name, so a blank `assamese` degrades rather than showing "Wheat ()".
 *
 * REVIEW NEEDED: the `assamese` values were added without a native speaker and
 * should be checked before this reaches cadres. `name` is what gets stored in
 * `restorations`, so correcting a translation here changes only the display and
 * cannot invalidate saved plans.
 */
const RABI_CROPS = [
  {
    category: 'Cereals',
    crops: [
      { name: 'Wheat', local: 'Gaham', assamese: 'গহম' },
      { name: 'Winter/Rabi Maize', local: 'Bhutta / Maki', assamese: 'মাকৈ' },
      { name: 'Bora Rice', local: 'Bora Dhan', assamese: 'বʼৰো ধান' },
      { name: 'Barley', local: 'Yav', assamese: 'যৱ' },
    ],
  },
  {
    category: 'Pulses / Lentils',
    crops: [
      { name: 'Lentil', local: 'Mosur Maah', assamese: 'মচুৰ মাহ' },
      { name: 'Grass Pea / Khesari', local: 'Khesari Maah', assamese: 'খেচাৰী মাহ' },
      { name: 'Field Pea', local: 'Matimah / Motor', assamese: 'মটৰ মাহ' },
      { name: 'Chickpea / Bengal Gram', local: 'Boot Maah', assamese: 'বুট মাহ' },
      { name: 'Black Gram', local: 'Mati Maah', assamese: 'মাটি মাহ' },
      { name: 'Green Gram', local: 'Sonamoong / Moog Maah', assamese: 'সোনামুগ' },
    ],
  },
  {
    category: 'Oilseeds',
    crops: [
      { name: 'Rapeseed & Mustard', local: 'Sarisha / Kharisha', assamese: 'সৰিয়হ' },
      { name: 'Linseed', local: 'Tishi', assamese: 'তিচি' },
      { name: 'Sunflower', local: 'Suryamukhi', assamese: 'সূৰ্যমুখী' },
      { name: 'Groundnut', local: 'Bhuisowa Badam', assamese: 'বাদাম' },
      { name: 'Sesame', local: 'Til', assamese: 'তিল' },
    ],
  },
  {
    category: 'Vegetables',
    crops: [
      { name: 'Potato', local: 'Aalu', assamese: 'আলু' },
      { name: 'Onion', local: 'Piyaaj', assamese: 'পিয়াঁজ' },
      { name: 'Garlic', local: 'Naharu', assamese: 'নহৰু' },
      { name: 'Cabbage', local: 'Pattagos', assamese: 'বন্ধাকবি' },
      { name: 'Cauliflower', local: 'Phoolgos', assamese: 'ফুলকবি' },
      { name: 'Tomato', local: 'Bilahi', assamese: 'বিলাহী' },
      { name: 'Radish', local: 'Mulaa', assamese: 'মূলা' },
      { name: 'Brinjal', local: 'Begun / Bengena', assamese: 'বেঙেনা' },
      { name: 'Leafy vegetables', local: 'Paleng xaak, etc.', assamese: 'শাক-পাচলি' },
    ],
  },
  {
    category: 'Spices & Condiments',
    crops: [
      { name: 'Coriander', local: 'Dhania paat', assamese: 'ধনিয়া পাত' },
      { name: 'Fenugreek', local: 'Methi', assamese: 'মেথি' },
      { name: 'Ginger', local: 'Aada', assamese: 'আদা' },
    ],
  },
  {
    category: 'Fodder Crops',
    crops: [
      { name: 'Oat', local: 'Jai / Oat ghah', assamese: 'জই ঘাঁহ' },
      { name: 'Berseem', local: 'Berseem ghah', assamese: 'বাৰছিম ঘাঁহ' },
      { name: 'Maize (fodder type)', local: 'Maki ghah', assamese: 'মাকৈ ঘাঁহ' },
    ],
  },
];

module.exports = { RABI_CROPS };
