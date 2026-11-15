/**
 * Runtime configuration for Lambda. Secrets come from SSM Parameter Store
 * (SecureString), read once per cold start and cached for the life of the container.
 */
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';

const ssm = new SSMClient({});
const cache = new Map<string, Promise<string>>();

export const getSecret = (name: string): Promise<string> => {
  let p = cache.get(name);
  if (!p) {
    p = ssm
      .send(new GetParameterCommand({ Name: name, WithDecryption: true }))
      .then((r) => {
        const v = r.Parameter?.Value;
        if (!v) throw new Error(`SSM parameter ${name} is empty`);
        return v;
      })
      .catch((e) => {
        cache.delete(name); // retry on the next request instead of caching a failure
        throw e;
      });
    cache.set(name, p);
  }
  return p;
};

export const requireEnv = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
};
