import { OAuth2Client } from 'google-auth-library';

export const STATUS_AUDIENCE = 'https://lms-backend-515109143375.asia-southeast1.run.app/api/auth/sitetalent/project-active';
const client = new OAuth2Client();
type ClaimVerifier = (idToken:string, audience:string) => Promise<string | undefined>;
const googleSubject:ClaimVerifier = async (idToken, audience) =>
  (await client.verifyIdToken({idToken,audience})).getPayload()?.sub;

export async function acceptsSiteTalentWorkload(
  token:string|undefined, subject:string, verify:ClaimVerifier=googleSubject,
):Promise<boolean> {
  if (!/^\d{16,30}$/.test(subject) || !token ||
      token.length>8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return false;
  try { return await verify(token, STATUS_AUDIENCE) === subject; }
  catch { return false; }
}
