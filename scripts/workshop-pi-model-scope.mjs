// Pi resolves enabledModels itself, including aliases, globs and provider-qualified IDs.
export default function workshopModelScope(pi) {
  pi.on('session_start', (_event, context) => {
    if (context.scopedModels?.length) {
      const models = context.scopedModels.map(({model: {provider, id, name}}) => ({provider, id, name}));
      context.ui.setStatus('skills-space-model-scope', JSON.stringify(models));
    }
  });
}
