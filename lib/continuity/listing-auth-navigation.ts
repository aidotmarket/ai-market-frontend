'use client';

import { createContext } from 'react';

// Only the marketplace return boundary supplies an observer for this link.
export const ListingSignupNavigation = createContext<((destination: string | null) => void) | null>(null);
