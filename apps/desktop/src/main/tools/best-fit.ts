// The plain ASCII letters and digits that a Windows code page writes for a
// character of U+0080 and above that it does not hold, its best fit, beyond
// the character's own letters without their marks, which `shell-answer.ts`
// finds by itself (`ğ` is `g`, `İ` is `I`): `ı` is `i`, `ß` is `s`, `α` is
// `a`. Read on 2026-12-24 from the encoders of .NET Framework, whose
// fallback is the code page's best fit: every character of the Basic
// Multilingual Plane that one of the code pages 437, 720, 737, 775, 850,
// 852, 855, 857, 858, 860, 861, 862, 863, 865, 866, 869, 874, 932, 936, 949,
// 950, and 1250 to 1258 writes as one ASCII letter or digit. A character
// that two code pages write differently has the letters of both (`ð` is `d`
// in some and `e` in others). Only ASCII letters and digits are here, never
// a character of a name itself, which the tests check.

/** The best-fit letters of a character beyond its own, by the character. */
export const BEST_FIT_LETTERS: ReadonlyMap<string, string> = new Map([
  ["\u00a2", "c"], // ¢
  ["\u00a3", "L"], // £
  ["\u00a4", "o"], // ¤
  ["\u00a5", "Y"], // ¥
  ["\u00a9", "c"], // ©
  ["\u00ae", "Rr"], // ®
  ["\u00b0", "o"], // °
  ["\u00b5", "u"], // µ
  ["\u00b9", "3"], // ¹
  ["\u00bc", "1"], // ¼
  ["\u00bd", "1"], // ½
  ["\u00be", "3"], // ¾
  ["\u00c6", "A"], // Æ
  ["\u00d0", "D"], // Ð
  ["\u00d7", "Xx"], // ×
  ["\u00d8", "O"], // Ø
  ["\u00de", "T"], // Þ
  ["\u00df", "s"], // ß
  ["\u00e6", "a"], // æ
  ["\u00e8", "c"], // è
  ["\u00f0", "de"], // ð
  ["\u00f8", "o"], // ø
  ["\u00fe", "t"], // þ
  ["\u0110", "D"], // Đ
  ["\u0111", "d"], // đ
  ["\u0126", "H"], // Ħ
  ["\u0127", "h"], // ħ
  ["\u0131", "i"], // ı
  ["\u0141", "L"], // Ł
  ["\u0142", "l"], // ł
  ["\u0152", "O"], // Œ
  ["\u0153", "o"], // œ
  ["\u0166", "T"], // Ŧ
  ["\u0167", "t"], // ŧ
  ["\u0180", "b"], // ƀ
  ["\u0189", "D"], // Ɖ
  ["\u0191", "F"], // Ƒ
  ["\u0192", "f"], // ƒ
  ["\u0197", "I"], // Ɨ
  ["\u019a", "l"], // ƚ
  ["\u019f", "O"], // Ɵ
  ["\u01a9", "S"], // Ʃ
  ["\u01ab", "t"], // ƫ
  ["\u01ae", "T"], // Ʈ
  ["\u01b6", "Zz"], // ƶ
  ["\u01e4", "G"], // Ǥ
  ["\u01e5", "g"], // ǥ
  ["\u0261", "g"], // ɡ
  ["\u0278", "f"], // ɸ
  ["\u0393", "G"], // Γ
  ["\u0398", "T"], // Θ
  ["\u03a3", "S"], // Σ
  ["\u03a6", "F"], // Φ
  ["\u03a9", "O"], // Ω
  ["\u03b1", "a"], // α
  ["\u03b4", "d"], // δ
  ["\u03b5", "e"], // ε
  ["\u03bc", "u"], // μ
  ["\u03c0", "p"], // π
  ["\u03c3", "s"], // σ
  ["\u03c4", "t"], // τ
  ["\u03c6", "f"], // φ
  ["\u04bb", "h"], // һ
  ["\u0660", "0"], // ٠
  ["\u0661", "1"], // ١
  ["\u0662", "2"], // ٢
  ["\u0663", "3"], // ٣
  ["\u0664", "4"], // ٤
  ["\u0665", "5"], // ٥
  ["\u0666", "6"], // ٦
  ["\u0667", "7"], // ٧
  ["\u0668", "8"], // ٨
  ["\u0669", "9"], // ٩
  ["\u2078", "9"], // ⁸
  ["\u2081", "0"], // ₁
  ["\u20a4", "L"], // ₤
  ["\u20a7", "P"], // ₧
  ["\u20dd", "O"], // U+20DD
  ["\u2107", "E"], // ℇ
  ["\u2118", "Pp"], // ℘
  ["\u2122", "t"], // ™
  ["\u2126", "O"], // Ω
  ["\u212e", "e"], // ℮
  ["\u2193", "v"], // ↓
  ["\u2205", "O"], // ∅
  ["\u2211", "S"], // ∑
  ["\u221a", "Vv"], // √
  ["\u221e", "8"], // ∞
  ["\u221f", "L"], // ∟
  ["\u2229", "n"], // ∩
  ["\u2514", "L"], // └
  ["\u252c", "T"], // ┬
  ["\u2558", "L"], // ╘
  ["\u2559", "L"], // ╙
  ["\u255a", "L"], // ╚
  ["\u2564", "T"], // ╤
  ["\u2565", "T"], // ╥
  ["\u2566", "T"], // ╦
  ["\u25cb", "0"], // ○
  ["\u25d9", "0"], // ◙
  ["\u263a", "O"], // ☺
  ["\u263b", "O"], // ☻
  ["\u263c", "0"], // ☼
  ["\u266a", "d"], // ♪
  ["\u266b", "d"], // ♫
  ["\u2713", "V"], // ✓
  ["\u3007", "O"], // 〇
]);
