import type { Metadata } from 'next';
import { OutletList } from './outlet-list';

export const metadata: Metadata = { title: 'Order for pickup' };

export default function OrderPage() {
  return <OutletList />;
}
