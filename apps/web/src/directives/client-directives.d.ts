// Teaches the template type-checker about client:ondemand (see ondemand.ts). The value is
// a selector for triggers that live outside the island; bare, only presses on the island
// itself are replayed.
import 'astro';

declare module 'astro' {
  interface AstroClientDirectives {
    'client:ondemand'?: string | boolean;
  }
}
