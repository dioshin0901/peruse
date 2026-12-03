// Represents each individual reference list

export interface Collection {
  id: string;
  name: string;
  description?: string;
  paperIds?: string[]; // List of paper.id strings belonging to this collection
  createdAt: number;
  updatedAt: number;
  parentId?: string | null;
  color?: string;
}
