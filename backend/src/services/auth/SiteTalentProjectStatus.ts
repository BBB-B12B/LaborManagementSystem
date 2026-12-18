import { createHmac, timingSafeEqual } from 'node:crypto';

export function acceptsSiteTalentStatusCheck(id: string, proof: unknown, key: unknown, now=Date.now()) {
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) ||
      typeof proof !== 'string' || !/^\d{10}\.[a-f0-9]{64}$/.test(proof)) return false;
  const [stamp, signature]=proof.split('.');
  if (Math.abs(Math.floor(now/1000)-Number(stamp))>30) return false;
  const digest=createHmac('sha256',Buffer.from(key,'hex')).update(`sitetalent-project-status-v1\n${stamp}\n${id}`).digest();
  return timingSafeEqual(digest,Buffer.from(signature,'hex'));
}
