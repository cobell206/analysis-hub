// Bolt property classes and grades: proof strength Sp, yield strength Sy and tensile strength Su (MPa, the specified
// minimums) and Young's modulus E (GPa). A class whose strengths change with size carries the sizes each row covers
// (upTo: the largest diameter, mm).
//   ISO 898-1 (carbon and alloy steel): 4.6 to 12.9; class 8.8 is stronger over 16 mm.
//   ISO 3506-1 (stainless): A2 and A4 in classes 70 and 80. The standard gives no proof stress for bolts: 0.85 of the
//     0.2 % proof stress is used (Shigley's rule where a proof strength is missing).
//   SAE J429: grades 2, 5 and 8 (Shigley, Table 8-9), from ksi.
const KSI = 6.894757;
const sae = (Sp, Su, Sy) => ({ Sp: Sp * KSI, Sy: Sy * KSI, Su: Su * KSI });

export const GRADES = {
  4.6: { label: 'Class 4.6', E: 207, rows: [{ Sp: 225, Sy: 240, Su: 400 }] },
  4.8: { label: 'Class 4.8', E: 207, rows: [{ Sp: 310, Sy: 340, Su: 420 }] },
  5.8: { label: 'Class 5.8', E: 207, rows: [{ Sp: 380, Sy: 420, Su: 520 }] },
  8.8: { label: 'Class 8.8', E: 207, rows: [{ upTo: 16, Sp: 580, Sy: 640, Su: 800 }, { Sp: 600, Sy: 660, Su: 830 }] },
  9.8: { label: 'Class 9.8', E: 207, rows: [{ Sp: 650, Sy: 720, Su: 900 }] },
  10.9: { label: 'Class 10.9', E: 207, rows: [{ Sp: 830, Sy: 940, Su: 1040 }] },
  12.9: { label: 'Class 12.9', E: 207, rows: [{ Sp: 970, Sy: 1100, Su: 1220 }] },
  'A2-70': { label: 'Stainless A2-70', E: 193, rows: [{ Sp: 0.85 * 450, Sy: 450, Su: 700 }] },
  'A4-70': { label: 'Stainless A4-70', E: 193, rows: [{ Sp: 0.85 * 450, Sy: 450, Su: 700 }] },
  'A2-80': { label: 'Stainless A2-80', E: 193, rows: [{ Sp: 0.85 * 600, Sy: 600, Su: 800 }] },
  'A4-80': { label: 'Stainless A4-80', E: 193, rows: [{ Sp: 0.85 * 600, Sy: 600, Su: 800 }] },
  sae2: { label: 'SAE Grade 2', E: 207, rows: [{ upTo: 19.05, ...sae(55, 74, 57) }, { ...sae(33, 60, 36) }] },
  sae5: { label: 'SAE Grade 5', E: 207, rows: [{ upTo: 25.4, ...sae(85, 120, 92) }, { ...sae(74, 105, 81) }] },
  sae8: { label: 'SAE Grade 8', E: 207, rows: [{ ...sae(120, 150, 130) }] },
  custom: { label: 'Custom' },
};

// The strengths of a bolt's grade at its diameter d (mm): { label, Sp, Sy, Su, E }. 'custom' takes the bolt's own.
export function gradeOf(bolt, d) {
  if (bolt.grade === 'custom') return { label: 'Custom', ...bolt.customGrade };
  const g = GRADES[bolt.grade];
  if (!g) return null;
  const row = g.rows.find((r) => r.upTo === undefined || d <= r.upTo + 1e-9) || g.rows[g.rows.length - 1];
  return { label: g.label, E: g.E, Sp: row.Sp, Sy: row.Sy, Su: row.Su };
}
