import { request } from 'node:http';
import { OWNER_EMAIL, OWNER_PASSWORD } from './helpers';

/**
 * Signs the owner in once for the set-up calls of all tests: sign-in is limited to 10 per minute
 * per address. Straight to the API, because Node can't look up demo.localhost.
 */
export default async function globalSetup(): Promise<void> {
  process.env.E2E_OWNER_TOKEN = await new Promise<string>((resolve, reject) => {
    const req = request(
      'http://localhost:4000/api/v1/auth/login',
      { method: 'POST', headers: { Host: 'demo.localhost', 'Content-Type': 'application/json' } },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          const { accessToken } = JSON.parse(body) as { accessToken?: string };
          if (accessToken) resolve(accessToken);
          else reject(new Error(`The demo owner can't sign in: ${body}`));
        });
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify({ email: OWNER_EMAIL, password: OWNER_PASSWORD }));
  });
}
