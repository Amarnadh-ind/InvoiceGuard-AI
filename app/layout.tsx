import "./globals.css";
export const metadata = { title: "Invoice Check", description: "Read supplier invoices and show what is safe to approve." };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (<html lang="en"><body>{children}</body></html>);
}
