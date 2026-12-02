// Existing tables gain these columns only through the v49 migration.
const DICTATION_COLUMNS = {
  word_tests: {
    mode: "TEXT NOT NULL DEFAULT 'self' CHECK(mode IN ('self', 'parent_dictation') AND (mode = 'self' OR (language = 'en' AND skill = 'write')))",
    audio_accent: "TEXT NOT NULL DEFAULT 'uk' CHECK(audio_accent IN ('uk', 'us'))",
  },
  word_test_items: {
    grade: "TEXT CHECK(grade IS NULL OR (result IS NOT NULL AND typed_answer IS NULL AND ((grade IN ('fluent', 'hesitant') AND result = 'correct') OR (grade IN ('prompted', 'unknown') AND result = 'wrong'))))",
  },
};

function dictationTableDefinition(sql, table) {
  const columns = DICTATION_COLUMNS[table];
  if (!columns) return sql;
  // SQLite places ALTER-added columns before the table-level constraints.
  const added = Object.entries(columns).map(([name, type]) => `  ${name} ${type},`).join('\n');
  return sql.replace(/\n  CHECK\(/, `\n${added}\n  CHECK(`);
}

module.exports = { DICTATION_COLUMNS, dictationTableDefinition };
