import type { PaymentCountry } from "@/lib/billing/payment-jurisdiction";

const CA = "AB Alberta|BC British Columbia|MB Manitoba|NB New Brunswick|NL Newfoundland and Labrador|NS Nova Scotia|NT Northwest Territories|NU Nunavut|ON Ontario|PE Prince Edward Island|QC Quebec|SK Saskatchewan|YT Yukon";
const US = "AL Alabama|AK Alaska|AZ Arizona|AR Arkansas|CA California|CO Colorado|CT Connecticut|DE Delaware|DC District of Columbia|FL Florida|GA Georgia|HI Hawaii|ID Idaho|IL Illinois|IN Indiana|IA Iowa|KS Kansas|KY Kentucky|LA Louisiana|ME Maine|MD Maryland|MA Massachusetts|MI Michigan|MN Minnesota|MS Mississippi|MO Missouri|MT Montana|NE Nebraska|NV Nevada|NH New Hampshire|NJ New Jersey|NM New Mexico|NY New York|NC North Carolina|ND North Dakota|OH Ohio|OK Oklahoma|OR Oregon|PA Pennsylvania|PR Puerto Rico|RI Rhode Island|SC South Carolina|SD South Dakota|TN Tennessee|TX Texas|UT Utah|VT Vermont|VA Virginia|WA Washington|WV West Virginia|WI Wisconsin|WY Wyoming";
const list = (raw: string) => raw.split("|").map((entry) => ({ code: entry.slice(0, 2), label: entry.slice(3) }));

export const REGIONS: Readonly<Record<PaymentCountry, readonly { code: string; label: string }[]>> = { CA: list(CA), US: list(US) };

export const isRegionOf = (country: PaymentCountry, code: string): boolean => REGIONS[country].some((region) => region.code === code);
export const regionLabel = (country: PaymentCountry, code: string): string => REGIONS[country].find((region) => region.code === code)?.label ?? code;
