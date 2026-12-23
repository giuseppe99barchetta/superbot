<script lang="ts">
  // How far an approval for the whole request goes. Ours, in a box of its own: a Bot's text can't pass for it.
  import Icon from "./Icon.svelte";
  let { id, text }: { id?: string; text: string } = $props();
</script>

<p class="ask-detail ask-scope" {id}><Icon name="shield" /><span><b>For the whole request.</b> {text}</span></p>
