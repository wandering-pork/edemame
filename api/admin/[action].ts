// GET|POST /api/admin/{login,logout,me,overview,accounts,account,ai-costs,alerts}.
// One function for every admin endpoint (Vercel Hobby plan: max 12 functions);
// the handlers and dispatch live in api/_lib/admin/.
import { createAdminRouter } from "../_lib/admin/router";

export default createAdminRouter();
