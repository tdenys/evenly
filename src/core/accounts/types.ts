// Module pur, indépendant des autres modules de src/core — même principe d'isolation.

export interface Account {
  id: string;
  label: string;
  description: string | null;
}
