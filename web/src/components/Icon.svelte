<script lang="ts">
  import { ICONS, type IconName } from "../lib/icons.ts";
  let { name, class: cls = "" }: { name: IconName; class?: string } = $props();
</script>

<svg class="ic {cls}" viewBox="0 0 24 24" aria-hidden="true">{@html ICONS[name]}</svg>
