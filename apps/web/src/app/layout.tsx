import './globals.css';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Billing Platform - 支付与订阅计费',
  description: '平台套餐配置与计费运营后台',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
