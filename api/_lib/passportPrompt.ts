// The passport scan prompt and field clean-up, shared by api/scan-passport-gemini.ts and the model
// quality test (scripts/ai-eval/, Usage tracking U.8) so both send and read exactly the same thing.

export const PASSPORT_FIELDS = [
  "firstName", "lastName", "dateOfBirth", "nationality", "passportNumber", "expiryDate", "gender",
] as const;

export type PassportFields = Record<(typeof PASSPORT_FIELDS)[number], string>;

export const PASSPORT_SCAN_PROMPT = `Analyze this passport image and extract the following information. Return your response as a JSON object with these exact fields:

{
  "firstName": "first name or given names from the passport",
  "lastName": "surname or family name from the passport",
  "dateOfBirth": "date of birth in YYYY-MM-DD format",
  "nationality": "country name",
  "passportNumber": "passport number",
  "expiryDate": "expiration date in YYYY-MM-DD format",
  "gender": "Male/Female/Other"
}

Use empty string for fields you cannot read. Return ONLY the JSON object.`;

/** The seven fields from a parsed reply, as trimmed strings ("" when missing). */
export function passportFields(extractedData: any): PassportFields {
  return {
    firstName: String(extractedData.firstName || "").trim(),
    lastName: String(extractedData.lastName || "").trim(),
    dateOfBirth: String(extractedData.dateOfBirth || "").trim(),
    nationality: String(extractedData.nationality || "").trim(),
    passportNumber: String(extractedData.passportNumber || "").trim(),
    expiryDate: String(extractedData.expiryDate || "").trim(),
    gender: String(extractedData.gender || "").trim(),
  };
}
