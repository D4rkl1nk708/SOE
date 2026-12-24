import { createContext } from "react";

// O primeiro usuário local mantém suas chaves anteriores à 6.16.1.
// Outros IDs nunca leem nem reenviam a fila do primeiro usuário.
export function bankKey(key: string, userId = 1) {
  return userId === 1 ? key : key + ":user:" + userId;
}
export const BankOwner = createContext(1);
