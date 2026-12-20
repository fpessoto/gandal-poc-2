export interface InventoryItem {
  sku: string;
  name: string;
  quantity: number;
}

export function isAvailable(item: InventoryItem, requested: number): boolean {
  return requested > 0 && item.quantity >= requested;
}

export function reserve(item: InventoryItem, requested: number): InventoryItem {
  if (!isAvailable(item, requested)) {
    throw new Error(`Insufficient stock for ${item.sku}`);
  }

  return {
    ...item,
    quantity: item.quantity - requested,
  };
}

export function findBySku(items: InventoryItem[], sku: string): InventoryItem | undefined {
  return items.find((item) => item.sku === sku);
}
