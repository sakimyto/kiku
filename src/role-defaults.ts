const stockButtonDefaults = { variant: "primary" } as const;

/** Defaults understood by the standalone, contract-free helper. */
export function stockRoleDefaults(role: string): Readonly<Record<string, string>> | undefined {
  return role === "button" ? stockButtonDefaults : undefined;
}
