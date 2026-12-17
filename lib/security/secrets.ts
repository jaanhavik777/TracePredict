export function isServiceSecret(value: string | undefined): value is string {
  return !!value && new TextEncoder().encode(value).byteLength >= 32
    && !/[\s\p{C}]/u.test(value) && new Set(value).size >= 8;
}
