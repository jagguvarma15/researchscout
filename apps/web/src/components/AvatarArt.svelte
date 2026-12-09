<script lang="ts">
  // One crew member, drawn. The drawing itself is lib/avatar-art.ts: filled shapes with
  // their colours on them, so this component brings one rule - the round clip - to the
  // stylesheet every page loads first, whatever the size of the set.
  //
  // {@html} is safe here for one reason: the markup is built from constants in that
  // module. The slug only chooses which constant, and a name outside the set draws nothing.
  // Decorative wherever it appears; the accessible name lives on the control around it.

  import { avatarArt } from '../lib/avatar-art';
  import type { AvatarSlug } from '../lib/avatars';

  let { slug, size = 40 }: { slug: AvatarSlug; size?: number } = $props();
</script>

<svg class="owl-avatar" viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
  {@html avatarArt(slug)}
</svg>

<style>
  .owl-avatar {
    display: block;
    flex: none;
    border-radius: 50%;
  }
</style>
