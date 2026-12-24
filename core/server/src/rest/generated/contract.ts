// Written by `npm run generate` from api/openapi.yaml. Do not edit.

export interface paths {
  '/v1/config': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read what a client needs before anyone signs in */
    get: operations['getPublicConfig'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/theme/logo': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the logo */
    get: operations['getLogo'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/files/{token}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Open a file through its short-lived link */
    get: operations['openFile'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/contact': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Leave a message for the support team */
    post: operations['contactSupport'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/auth/staff': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Sign a staff member in
     * @description Answers 401 with the reason `totp_required` when a second factor is missing.
     */
    post: operations['signInStaff'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/auth/invitation': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Accept a setup or invitation link and sign in */
    post: operations['acceptInvitation'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/auth/customer': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Open the session of a customer from a token signed by the host app */
    post: operations['startCustomerSession'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/auth/visitor': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Open the session of a visitor */
    post: operations['startVisitorSession'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/auth/refresh': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Replace the tokens of a session */
    post: operations['refreshSession'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/auth/revoke': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Close a session */
    post: operations['revokeSession'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/auth/step-up': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Prove your identity again before a destructive action */
    post: operations['stepUp'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/me': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read who is signed in */
    get: operations['getMe'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/me/password': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Change your password and close your other sessions */
    post: operations['changePassword'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/me/totp': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Start the setup of the second factor */
    post: operations['startTotp'];
    /** Remove the second factor */
    delete: operations['disableTotp'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/me/totp/confirm': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Turn the second factor on with a first code */
    post: operations['confirmTotp'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/staff': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the staff */
    get: operations['listStaff'];
    put?: never;
    /** Create an account and its invitation link */
    post: operations['createStaff'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/staff/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /** Change the name, the role or the state of an account */
    patch: operations['updateStaff'];
    trace?: never;
  };
  '/v1/staff/{id}/invitation': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Create a new link to choose a password */
    post: operations['inviteStaff'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/api-keys': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the API keys */
    get: operations['listApiKeys'];
    put?: never;
    /** Create an API key, shown once */
    post: operations['createApiKey'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/api-keys/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Revoke an API key at once */
    delete: operations['revokeApiKey'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/conversations': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Open a conversation with the agent of your audience */
    post: operations['startConversation'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/conversations/messages': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Send a message and stream the answer */
    post: operations['sendMessage'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/conversations/tool-results': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Give the result of a tool of the host page and stream the rest */
    post: operations['sendToolResult'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/conversations/resolution': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Say whether the problem is solved */
    post: operations['answerResolution'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/conversations/handover': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Pass the conversation to a person, even when no model answers */
    post: operations['requestHandover'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/conversations/ratings': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Rate an answer of the agent */
    post: operations['rateAnswer'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/actions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the actions, such as the ones to approve */
    get: operations['listActions'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/actions/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read an action you asked for, or any one for the staff */
    get: operations['getAction'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/actions/{id}/confirm': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Confirm an action you asked for
     * @description With the state of the conversation, the agent goes on and tells what happened. Answers 403 with the code `step_up_required` when the identity must be proven again.
     */
    post: operations['confirmAction'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/actions/{id}/cancel': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Cancel an action you asked for
     * @description With the state of the conversation, the agent goes on and tells what happened. Answers 403 with the code `step_up_required` when the identity must be proven again.
     */
    post: operations['cancelAction'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/actions/{id}/approve': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Approve an action that waits for the staff, which runs it */
    post: operations['approveAction'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/actions/{id}/reject': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Reject an action that waits for the staff */
    post: operations['rejectAction'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tickets': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List your tickets, or the ones of the inbox for the staff */
    get: operations['listTickets'];
    put?: never;
    /** Open a ticket */
    post: operations['createTicket'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tickets/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read a ticket with its history */
    get: operations['getTicket'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /** Change the category or the subject of a ticket */
    patch: operations['updateTicket'];
    trace?: never;
  };
  '/v1/tickets/{id}/messages': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Reply on a ticket, or add an internal note */
    post: operations['replyToTicket'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tickets/{id}/status': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /**
     * Solve, reopen or close a ticket
     * @description Gives a new linked ticket when it is too late to reopen this one.
     */
    put: operations['setTicketStatus'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tickets/{id}/assignee': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /** Give a ticket to a staff member, or to nobody */
    put: operations['assignTicket'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tickets/{id}/merge': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Merge a ticket into another one of the same customer */
    post: operations['mergeTicket'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tickets/{id}/rating': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /** Rate a solved ticket */
    put: operations['rateTicket'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tickets/{id}/drafts': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Ask the agent for a draft answer, which appears on the ticket */
    post: operations['requestDraft'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tickets/{id}/drafts/{messageId}/send': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Send a draft of the agent, edited or not */
    post: operations['sendDraft'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tickets/{id}/drafts/{messageId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Delete a draft with the actions it proposed */
    delete: operations['dropDraft'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tickets/{id}/events': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Follow the changes of a ticket */
    get: operations['followTicket'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/inbox/counts': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Count the tickets that need the staff */
    get: operations['getInboxCounts'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/inbox/events': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Follow the changes of every ticket */
    get: operations['followInbox'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/categories': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the categories of tickets */
    get: operations['listCategories'];
    put?: never;
    /** Create a category */
    post: operations['createCategory'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/categories/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /** Change a category; its key stays the same */
    put: operations['updateCategory'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/saved-replies': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the saved replies */
    get: operations['listSavedReplies'];
    put?: never;
    /** Create a saved reply */
    post: operations['createSavedReply'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/saved-replies/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /** Change a saved reply */
    put: operations['updateSavedReply'];
    post?: never;
    /** Delete a saved reply */
    delete: operations['deleteSavedReply'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/saved-replies/{id}/render': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Fill a saved reply for a ticket */
    post: operations['renderSavedReply'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/attachments': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Upload a file to attach to a message */
    post: operations['uploadAttachment'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/attachments/{id}/link': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Create a link that opens a file for 5 minutes */
    post: operations['createFileLink'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/customers': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Find customers */
    get: operations['listCustomers'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/customers/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read a customer */
    get: operations['getCustomer'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/connectors': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the connections to the host app */
    get: operations['listConnectors'];
    put?: never;
    /** Connect an API or a database of the host app */
    post: operations['createConnector'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/connectors/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /** Change a connector */
    patch: operations['updateConnector'];
    trace?: never;
  };
  '/v1/connectors/{id}/schema': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the schema of the host database, never its rows */
    get: operations['getDatabaseSchema'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/connectors/{id}/policy-suggestion': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Draft a data policy from the schema */
    get: operations['suggestDataPolicy'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/connectors/{id}/policies': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the versions of the data policy */
    get: operations['listDataPolicies'];
    put?: never;
    /** Save a data policy as a draft */
    post: operations['createDataPolicy'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/data-policies/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read a data policy with its problems and the tools it generates */
    get: operations['getDataPolicy'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/data-policies/{id}/publish': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Publish a data policy and its tools */
    post: operations['publishDataPolicy'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tools': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the tools */
    get: operations['listTools'];
    put?: never;
    /** Save a new version of a tool as a draft, and the tool when its name is new */
    post: operations['saveTool'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tools/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read a tool with its versions */
    get: operations['getTool'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /** Turn a tool on or off */
    patch: operations['enableTool'];
    trace?: never;
  };
  '/v1/tools/{id}/versions/{versionId}/publish': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Publish a version of a tool */
    post: operations['publishTool'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tool-tests': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Try a version of a tool as a test requester */
    post: operations['testTool'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/agents/{audience}/versions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the versions of an agent, newest first */
    get: operations['listAgentVersions'];
    put?: never;
    /** Save a new version of an agent as a draft */
    post: operations['saveAgent'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/agent-versions/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read a version of an agent */
    get: operations['getAgentVersion'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/agent-versions/{id}/publish': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Run the simulations of a version, then publish it
     * @description Answers 409 with the reason `simulations_failed` when a case fails and no override is given.
     */
    post: operations['publishAgent'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/agent-versions/{id}/simulations': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the results of the simulations on a version */
    get: operations['listSimulationResults'];
    put?: never;
    /** Run simulations on a version */
    post: operations['runSimulations'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/simulations': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the simulations */
    get: operations['listSimulations'];
    put?: never;
    /** Create a simulation */
    post: operations['createSimulation'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/simulations/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /** Change a simulation */
    put: operations['updateSimulation'];
    post?: never;
    /** Delete a simulation */
    delete: operations['deleteSimulation'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/knowledge/collections': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the collections */
    get: operations['listCollections'];
    put?: never;
    /** Create a collection */
    post: operations['createCollection'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/knowledge/collections/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Delete a collection with its documents */
    delete: operations['deleteCollection'];
    options?: never;
    head?: never;
    /** Change a collection */
    patch: operations['updateCollection'];
    trace?: never;
  };
  '/v1/knowledge/documents': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the documents */
    get: operations['listDocuments'];
    put?: never;
    /** Create documents, or replace the ones with the same external reference and language */
    post: operations['saveDocuments'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/knowledge/documents/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read a document */
    get: operations['getDocument'];
    put?: never;
    post?: never;
    /** Delete a document */
    delete: operations['deleteDocument'];
    options?: never;
    head?: never;
    /** Change a document */
    patch: operations['updateDocument'];
    trace?: never;
  };
  '/v1/knowledge/search': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Search the knowledge base as an agent does */
    post: operations['searchKnowledge'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/knowledge/suggestions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the documents suggested from tickets and unanswered questions */
    get: operations['listSuggestions'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/knowledge/suggestions/{id}/accept': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Turn a suggestion into a document */
    post: operations['acceptSuggestion'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/knowledge/suggestions/{id}/drop': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Drop a suggestion */
    post: operations['dropSuggestion'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/knowledge/gaps': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the questions without an answer */
    get: operations['listGaps'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/knowledge/gaps/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Drop a question */
    delete: operations['dropGap'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/knowledge/index': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the state of the semantic index */
    get: operations['getIndexStatus'];
    put?: never;
    /** Build the semantic index again with the current model */
    post: operations['rebuildIndex'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/settings/general': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the general settings */
    get: operations['getGeneralSettings'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /** Change the general settings */
    patch: operations['updateGeneralSettings'];
    trace?: never;
  };
  '/v1/settings/email': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the email settings */
    get: operations['getEmailSettings'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /** Change the email settings */
    patch: operations['updateEmailSettings'];
    trace?: never;
  };
  '/v1/settings/host': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the settings of the host token */
    get: operations['getHostSettings'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /** Change the settings of the host token */
    patch: operations['updateHostSettings'];
    trace?: never;
  };
  '/v1/settings/theme': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Change the look of the web apps
     * @description Answers 400 with a suggested colour when a pair is not readable.
     */
    patch: operations['updateTheme'];
    trace?: never;
  };
  '/v1/settings/theme/logo': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /** Set the logo */
    put: operations['setLogo'];
    post?: never;
    /** Remove the logo */
    delete: operations['deleteLogo'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/settings/email/test': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Send yourself a test email */
    post: operations['sendTestEmail'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/settings/email/dns-check': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Look for the SPF, DKIM and DMARC records of the sending domain */
    post: operations['checkEmailDomain'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/emails': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the log of the emails */
    get: operations['listEmails'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/llm/providers': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the model providers */
    get: operations['listLlmProviders'];
    put?: never;
    /** Add a model provider */
    post: operations['createLlmProvider'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/llm/providers/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Delete a model provider */
    delete: operations['deleteLlmProvider'];
    options?: never;
    head?: never;
    /** Change a model provider */
    patch: operations['updateLlmProvider'];
    trace?: never;
  };
  '/v1/llm/providers/{id}/test': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Test what a model can do */
    post: operations['testLlmModel'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/llm/models': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the model of each task */
    get: operations['listTaskModels'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/llm/models/{task}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /** Choose the model of a task */
    put: operations['setTaskModel'];
    post?: never;
    /** Leave a task without a model */
    delete: operations['removeTaskModel'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/webhooks': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the webhooks */
    get: operations['listWebhooks'];
    put?: never;
    /** Create a webhook; its signing secret is shown once */
    post: operations['createWebhook'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/webhooks/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** Delete a webhook */
    delete: operations['deleteWebhook'];
    options?: never;
    head?: never;
    /** Change a webhook */
    patch: operations['updateWebhook'];
    trace?: never;
  };
  '/v1/webhooks/{id}/test': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Send a test event */
    post: operations['testWebhook'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/webhooks/{id}/deliveries': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the events sent to a webhook */
    get: operations['listWebhookDeliveries'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/reports': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the resolution, the actions, the times and the ratings of a period */
    get: operations['getReport'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/usage': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the calls, tokens and cost of the models */
    get: operations['getUsage'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/topics': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List the topics */
    get: operations['listTopics'];
    put?: never;
    /** Create a topic */
    post: operations['createTopic'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/topics/figures': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the volume, the resolution and the handovers of each topic */
    get: operations['getTopicFigures'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/topics/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /** Accept, rename or drop a topic */
    patch: operations['updateTopic'];
    trace?: never;
  };
  '/v1/topics/{id}/merge': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Merge a topic into another one */
    post: operations['mergeTopic'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/audit-log': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read who did what */
    get: operations['listAuditLog'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/tool-calls': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the calls of the tools */
    get: operations['listToolCalls'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/privacy-requests': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Export or erase the data of a customer */
    post: operations['createPrivacyRequest'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/privacy-requests/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read the state of a request */
    get: operations['getPrivacyRequest'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/v1/privacy-requests/{id}/archive': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read the archive of an export
     * @description The archive is a JSON document.
     */
    get: operations['getPrivacyArchive'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
}
export type webhooks = Record<string, never>;
export interface components {
  schemas: {
    /** @description RFC 9457 problem details. `reason` tells apart the cases a client handles differently. */
    Problem: {
      type: string;
      title: string;
      status: number;
      /** @enum {string} */
      code:
        | 'invalid'
        | 'unauthenticated'
        | 'step_up_required'
        | 'forbidden'
        | 'not_found'
        | 'conflict'
        | 'too_large'
        | 'rate_limited'
        | 'unavailable'
        | 'unexpected';
      detail?: string;
      reason?: string;
      fields?: {
        [key: string]: string;
      };
      requestId?: string;
    };
    /** @enum {string} */
    Audience: 'visitor' | 'customer' | 'admin';
    /** @enum {string} */
    Role: 'admin' | 'support';
    /** @enum {string} */
    ApiScope:
      | 'knowledge:write'
      | 'tickets:read'
      | 'tickets:write'
      | 'reports:read'
      | 'privacy:manage'
      | 'mcp:tools';
    ThemeColors: {
      primary: string;
      onPrimary: string;
      background: string;
      surface: string;
      text: string;
    };
    Theme: {
      colors: {
        light?: components['schemas']['ThemeColors'];
        dark?: components['schemas']['ThemeColors'];
      };
      font: string | null;
      /** @enum {string} */
      defaultMode: 'system' | 'light' | 'dark' | 'high_contrast';
      hasLogo: boolean;
    };
    PublicConfig: {
      /** @description Shortest password of a member of the team. */
      passwordMinLength: number;
      apiVersion: string;
      instanceName: string;
      defaultLanguage: string;
      languages: string[];
      captcha: {
        /** @enum {string} */
        provider: 'turnstile' | 'hcaptcha' | 'recaptcha';
        siteKey: string;
      } | null;
      /** @description Origins that may embed the chat widget */
      allowedOrigins: string[];
      attachments: {
        maxBytes: number;
        extensions: string[];
      };
      categories: {
        /** Format: uuid */
        id: string;
        key: string;
        label: {
          [key: string]: string;
        };
      }[];
      theme: components['schemas']['Theme'];
    };
    Tokens: {
      accessToken: string;
      /** Format: date-time */
      accessTokenExpiresAt: Date | string;
      refreshToken: string;
      /** Format: date-time */
      refreshTokenExpiresAt: Date | string;
    };
    AccessToken: {
      accessToken: string;
      /** Format: date-time */
      expiresAt: Date | string;
    };
    StaffSession: {
      tokens: components['schemas']['Tokens'];
      me: components['schemas']['Me'];
      mustEnrollTotp: boolean;
    };
    CustomerSession: {
      tokens: components['schemas']['Tokens'];
      me: components['schemas']['Me'];
    };
    Me: {
      /** @enum {string} */
      kind: 'visitor' | 'customer' | 'staff' | 'api_key';
      /** Format: uuid */
      id: string;
      language: string;
      name?: string | null;
      email?: string | null;
      role?: components['schemas']['Role'];
      totpEnabled?: boolean;
      mustEnrollTotp?: boolean;
      scopes?: components['schemas']['ApiScope'][];
    };
    SignIn: {
      /** Format: email */
      email: string;
      password: string;
      totp?: string;
      recoveryCode?: string;
    };
    StepUp: {
      password?: string;
      totp?: string;
      recoveryCode?: string;
    };
    InvitationAcceptance: {
      token: string;
      name: string;
      password: string;
      /**
       * Format: email
       * @description Needed for the first administrator only
       */
      email?: string;
      language?: string;
    };
    Staff: {
      /** Format: uuid */
      id: string;
      email: string;
      name: string;
      role: components['schemas']['Role'];
      language: string;
      active: boolean;
      totpEnabled: boolean;
      /** @description True until the person has chosen a password */
      invited: boolean;
      /** Format: date-time */
      lastLoginAt: Date | string | null;
      /** Format: date-time */
      createdAt: Date | string;
    };
    OneTimeLink: {
      token: string;
      url: string | null;
      /** Format: date-time */
      expiresAt: Date | string;
    };
    ApiKey: {
      /** Format: uuid */
      id: string;
      name: string;
      prefix: string;
      scopes: components['schemas']['ApiScope'][];
      /** Format: date-time */
      expiresAt: Date | string | null;
      /** Format: date-time */
      lastUsedAt: Date | string | null;
      /** Format: date-time */
      revokedAt: Date | string | null;
      /** Format: date-time */
      createdAt: Date | string;
    };
    Conversation: {
      /** Format: uuid */
      id: string;
      audience: components['schemas']['Audience'];
      agentName: string;
      language: string;
      /** @enum {string} */
      status: 'active' | 'asking_resolution' | 'closed';
      /** @enum {string|null} */
      resolution: 'confirmed' | 'handed_over' | 'unconfirmed' | null;
      /** Format: uuid */
      ticketId: string | null;
      /** Format: date-time */
      expiresAt: Date | string;
    };
    /** @description Conversation sealed by the server. The client keeps it and sends it back; it can neither read nor change it. */
    SealedState: string;
    ConversationState: {
      state: components['schemas']['SealedState'];
      conversation: components['schemas']['Conversation'];
    };
    AnswerSource: {
      /** Format: uuid */
      documentId: string;
      title: string;
      url?: string | null;
    };
    /** @description What the requester agrees to. Escale writes it from the stored arguments, never the model. */
    ActionCard: {
      /** Format: uuid */
      id: string;
      toolName: string;
      title: string;
      body: string;
      details: {
        label: string;
        value: string;
      }[];
      changes: {
        field: string;
        before: unknown;
        after: unknown;
      }[];
      /** @enum {string} */
      risk: 'read' | 'write' | 'destructive';
      status: components['schemas']['ActionStatus'];
      needsApproval: boolean;
      needsStepUp: boolean;
      /** Format: uuid */
      ticketId: string | null;
      /** @enum {string} */
      requestedBy: 'visitor' | 'customer' | 'staff' | 'api_key';
      rejectedReason: string | null;
      /** Format: date-time */
      expiresAt: Date | string;
      /** Format: date-time */
      createdAt: Date | string;
    };
    /** @enum {string} */
    ActionStatus:
      | 'proposed'
      | 'confirmed'
      | 'awaiting_approval'
      | 'approved'
      | 'executed'
      | 'rejected'
      | 'expired'
      | 'failed';
    /** @description Data of one Server-Sent Event of a conversation. The event name repeats `type`. */
    AgentEvent:
      | {
          /** @constant */
          type: 'text';
          /** Format: uuid */
          messageId: string;
          text: string;
        }
      | {
          /** @constant */
          type: 'tool_progress';
          callId: string;
          tool: string;
          title: string;
          /** @enum {string} */
          status: 'started' | 'done' | 'failed';
        }
      | {
          /** @constant */
          type: 'action';
          action: components['schemas']['ActionCard'];
        }
      | {
          /** @constant */
          type: 'resolution';
        }
      | {
          /** @constant */
          type: 'handover';
          /** Format: uuid */
          ticketId: string | null;
          ticketLabel: string | null;
          /** @description True for a visitor, who leaves a message instead of a ticket */
          contact: boolean;
        }
      | {
          /** @constant */
          type: 'client_tool';
          callId: string;
          name: string;
          args: {
            [key: string]: unknown;
          };
        }
      | {
          /** @constant */
          type: 'message';
          /** Format: uuid */
          messageId: string;
          text: string;
          /** @constant */
          aiGenerated: true;
          sources: components['schemas']['AnswerSource'][];
        }
      | {
          /** @constant */
          type: 'error';
          code: string;
          message: string;
        }
      | {
          /** @constant */
          type: 'state';
          state: components['schemas']['SealedState'];
          conversation: components['schemas']['Conversation'];
        }
      | {
          /** @constant */
          type: 'done';
        };
    /** @description Something changed: read the ticket again. It holds no content. */
    LiveUpdate: {
      event: string;
      /** Format: uuid */
      ticketId: string;
    };
    /** @enum {string} */
    TicketStatus: 'open' | 'waiting_for_customer' | 'solved' | 'closed';
    Ticket: {
      /** Format: uuid */
      id: string;
      number: number;
      label: string;
      status: components['schemas']['TicketStatus'];
      subject: string | null;
      language: string;
      /** @enum {string} */
      channel: 'chat' | 'form' | 'api';
      category: string;
      /** Format: uuid */
      categoryId: string;
      /** Format: uuid */
      previousTicketId: string | null;
      /** @enum {string|null} */
      lastReplyBy: 'customer' | 'support' | 'ai_agent' | null;
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      updatedAt: Date | string;
      /** Format: date-time */
      solvedAt: Date | string | null;
      /** Format: date-time */
      closedAt: Date | string | null;
      /** @description What only the staff sees */
      staff?: {
        customer: {
          /** Format: uuid */
          id: string;
          name: string | null;
          email: string | null;
        } | null;
        /** Format: uuid */
        assigneeId: string | null;
        assigneeName: string | null;
        /** Format: uuid */
        topicId: string | null;
        summary: string | null;
        handoverReason: string | null;
        /** Format: date-time */
        waitingSince: Date | string | null;
        /** Format: date-time */
        firstResponseAt: Date | string | null;
        overdue: boolean;
        /** @enum {string|null} */
        solvedBy: 'agent' | 'staff' | 'customer' | 'system' | null;
        pendingApprovals: number;
      };
    };
    TicketMessage: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      author: 'customer' | 'support' | 'ai_agent';
      authorName: string | null;
      internal: boolean;
      draft: boolean;
      /** @enum {string} */
      origin: 'chat' | 'reply' | 'note' | 'draft' | 'system';
      body: string;
      aiGenerated: boolean;
      sources: components['schemas']['AnswerSource'][];
      /** Format: uuid */
      runId?: string | null;
      /** Format: date-time */
      createdAt: Date | string;
    };
    TicketEvent: {
      /** Format: uuid */
      id: string;
      kind: string;
      /** @enum {string} */
      actor: 'customer' | 'staff' | 'agent' | 'system' | 'api_key';
      data: {
        [key: string]: unknown;
      };
      /** Format: date-time */
      createdAt: Date | string;
    };
    Attachment: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      messageId: string | null;
      fileName: string;
      mediaType: string;
      sizeBytes: number;
      /** @enum {string} */
      scanStatus: 'clean' | 'not_scanned';
      /** Format: date-time */
      createdAt: Date | string;
    };
    AgentRun: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      profileVersionId: string;
      model: string | null;
      /** @enum {string} */
      status: 'running' | 'awaiting_confirmation' | 'done' | 'failed';
      steps: number;
      inputTokens: number;
      outputTokens: number;
      costMicros: number;
      errorCode: string | null;
      /** Format: date-time */
      startedAt: Date | string;
      /** Format: date-time */
      finishedAt: Date | string | null;
      calls: components['schemas']['ToolCall'][];
    };
    Rating: {
      helpful: boolean;
      comment: string | null;
    };
    TicketDetails: {
      ticket: components['schemas']['Ticket'];
      messages: components['schemas']['TicketMessage'][];
      attachments: components['schemas']['Attachment'][];
      events: components['schemas']['TicketEvent'][];
      actions: components['schemas']['ActionCard'][];
      rating: components['schemas']['Rating'] | null;
      runs?: components['schemas']['AgentRun'][];
    };
    TicketPage: {
      items: components['schemas']['Ticket'][];
      nextCursor: string | null;
    };
    NewTicket: {
      category: string;
      subject: string;
      description: string;
      attachmentIds?: string[];
      /** @description For an API key only: the customer the ticket belongs to */
      customerExternalId?: string;
    };
    RatingInput: {
      helpful: boolean;
      comment?: string;
    };
    Category: {
      /** Format: uuid */
      id: string;
      key: string;
      labels: {
        [key: string]: string;
      };
      sensitive: boolean;
      agentHint: string | null;
      position: number;
      active: boolean;
    };
    CategoryInput: {
      key: string;
      labels: {
        [key: string]: string;
      };
      /** @description The agent never answers alone on a ticket of a sensitive category */
      sensitive: boolean;
      agentHint: string | null;
      position: number;
      active: boolean;
    };
    SavedReply: {
      /** Format: uuid */
      id: string;
      title: string;
      body: string;
      language: string;
      /** Format: date-time */
      updatedAt: Date | string;
    };
    SavedReplyInput: {
      title: string;
      /** @description May hold {{customer_name}}, {{ticket_number}} and {{staff_name}} */
      body: string;
      language: string;
    };
    Customer: {
      /** Format: uuid */
      id: string;
      externalId: string;
      email: string | null;
      name: string | null;
      language: string;
      attributes: {
        [key: string]: unknown;
      };
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      lastSeenAt: Date | string;
    };
    CustomerPage: {
      items: components['schemas']['Customer'][];
      nextCursor: string | null;
    };
    Connector: {
      /** Format: uuid */
      id: string;
      name: string;
      /** @enum {string} */
      kind: 'http' | 'database';
      baseUrl: string | null;
      allowPrivateNetwork: boolean;
      hasCredential: boolean;
      credentialHeader: string | null;
      hasReadConnection: boolean;
      hasWriteConnection: boolean;
      /** Format: uuid */
      publishedPolicyId: string | null;
      timeoutMs: number;
      active: boolean;
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      updatedAt: Date | string;
    };
    ConnectorInput: {
      name: string;
      /** @enum {string} */
      kind: 'http' | 'database';
      baseUrl?: string | null;
      allowPrivateNetwork?: boolean;
      /** @description Sent as it is in the header: write the scheme too, such as `Bearer abc`. Write-only: leave it out to keep the stored value, send null to delete it */
      credential?: string | null;
      credentialHeader?: string | null;
      /** @description Write-only: leave it out to keep the stored value, send null to delete it */
      readDatabaseUrl?: string | null;
      /** @description Write-only: leave it out to keep the stored value, send null to delete it */
      writeDatabaseUrl?: string | null;
      timeoutMs?: number;
      active?: boolean;
    };
    /** @enum {string} */
    DataOperation: 'read' | 'update' | 'insert' | 'delete';
    DatabaseSchema: {
      tables: {
        name: string;
        comment: string | null;
        primaryKey: string[];
        columns: {
          name: string;
          type: string;
          nullable: boolean;
          hasDefault: boolean;
        }[];
        foreignKeys: {
          column: string;
          table: string;
          references: string;
        }[];
      }[];
      grants: {
        /** @enum {string} */
        role: 'read' | 'write';
        table: string;
        operations: components['schemas']['DataOperation'][];
      }[];
    };
    ColumnConstraints: {
      enum?: (string | number)[];
      maxLength?: number;
      pattern?: string;
      minimum?: number;
      maximum?: number;
    };
    PolicyColumn: {
      name: string;
      description?: string;
      read: components['schemas']['Audience'][];
      write: components['schemas']['Audience'][];
      filter: components['schemas']['Audience'][];
      constraints?: components['schemas']['ColumnConstraints'];
    };
    DataResource: {
      /** Format: uuid */
      id?: string;
      tableName: string;
      label: string;
      description: string;
      /** @enum {string} */
      scope: 'owned' | 'public' | 'staff';
      ownershipPath:
        | {
            column: string;
            references?: {
              table: string;
              column: string;
            };
          }[]
        | null;
      protected: boolean;
      operations: {
        visitor?: components['schemas']['DataOperation'][];
        customer?: components['schemas']['DataOperation'][];
        admin?: components['schemas']['DataOperation'][];
      };
      columns: components['schemas']['PolicyColumn'][];
      redactedColumns: string[];
    };
    DataPolicyInput: {
      customerTable: string;
      customerKeyColumn: string;
      resources: components['schemas']['DataResource'][];
    };
    DataPolicySummary: {
      /** Format: uuid */
      id: string;
      version: number;
      resources: number;
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      publishedAt: Date | string | null;
    };
    DataPolicySuggestion: {
      customerTable: string;
      customerKeyColumn: string;
      resources: components['schemas']['DataResource'][];
      notes: string[];
    };
    DataPolicyReview: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      connectorId: string;
      version: number;
      customerTable: string;
      customerKeyColumn: string;
      resources: components['schemas']['DataResource'][];
      schema: components['schemas']['DatabaseSchema'];
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      publishedAt: Date | string | null;
      problems: string[];
      warnings: string[];
      tools: {
        name: string;
        spec: components['schemas']['ToolSpec'];
      }[];
    };
    /** @description A JSON Schema (2020-12) without references */
    JsonSchema: {
      [key: string]: unknown;
    };
    MappedValue:
      | {
          arg: string;
        }
      | {
          const: string | number | boolean | null;
        }
      | {
          object: {
            [key: string]: components['schemas']['MappedValue'];
          };
        };
    RequestMapping: {
      /** @enum {string} */
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      path: string;
      query?: {
        [key: string]: components['schemas']['MappedValue'];
      };
      body?: components['schemas']['MappedValue'];
    };
    /** @enum {string} */
    Claim:
      'customer.id' | 'customer.external_id' | 'customer.email' | 'staff.id' | 'conversation.id';
    /** @description `{name}` is replaced by the value of an argument */
    ConfirmationTemplate: {
      title: string;
      body: string;
    };
    ToolSpec: {
      title: string;
      description: string;
      audiences: components['schemas']['Audience'][];
      roles: components['schemas']['Role'][];
      /** @enum {string} */
      risk: 'read' | 'write' | 'destructive';
      /** @enum {string} */
      confirmation: 'none' | 'requester' | 'approval';
      confirmationTemplate: {
        [key: string]: components['schemas']['ConfirmationTemplate'];
      } | null;
      inputSchema: components['schemas']['JsonSchema'];
      outputSchema: components['schemas']['JsonSchema'] | null;
      bindings: {
        parameter: string;
        claim: components['schemas']['Claim'];
      }[];
      ownership: {
        pointer: string;
        claim: components['schemas']['Claim'];
      } | null;
      outputFields: string[];
      redactedFields: string[];
      rateLimitPerMinute: number;
      requestMapping: components['schemas']['RequestMapping'] | null;
      databaseOperation: {
        /** @enum {string} */
        operation: 'find' | 'get' | 'update' | 'insert' | 'delete' | 'query';
      } | null;
      /** Format: uuid */
      dataResourceId: string | null;
      sqlText: string | null;
    };
    /** @enum {string} */
    ToolKind: 'builtin' | 'http' | 'database' | 'client';
    Tool: {
      /** Format: uuid */
      id: string;
      name: string;
      kind: components['schemas']['ToolKind'];
      /** Format: uuid */
      connectorId: string | null;
      /** Format: uuid */
      publishedVersionId: string | null;
      enabled: boolean;
      /** Format: date-time */
      updatedAt: Date | string;
      published?: {
        title: string;
        /** @enum {string} */
        risk: 'read' | 'write' | 'destructive';
        audiences: components['schemas']['Audience'][];
        version: number;
      } | null;
    };
    ToolVersion: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      toolId: string;
      name: string;
      kind: components['schemas']['ToolKind'];
      version: number;
      published: boolean;
      spec: components['schemas']['ToolSpec'];
      /** @description Why this version cannot be published */
      problems: string[];
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      publishedAt: Date | string | null;
    };
    ToolDetails: {
      tool: components['schemas']['Tool'];
      versions: components['schemas']['ToolVersion'][];
    };
    ToolDraft: {
      name: string;
      /** @enum {string} */
      kind: 'http' | 'database' | 'client';
      /** Format: uuid */
      connectorId: string | null;
      spec: components['schemas']['ToolSpec'];
    };
    ToolTest: {
      /** Format: uuid */
      versionId: string;
      args: {
        [key: string]: unknown;
      };
      principal: {
        audience: components['schemas']['Audience'];
        /** Format: uuid */
        customerId?: string;
      };
      /** @description Needed for a tool that changes data: it will really run */
      confirmed?: boolean;
    };
    ToolTestResult: {
      /** @enum {string} */
      outcome: 'ok' | 'refused' | 'failed' | 'client';
      reason?: string;
      refusedBy?: string;
      /** @description What is sent, with the secrets masked */
      request: unknown;
      /** @description What came back, before any filter */
      response: unknown;
      status: number | null;
      /** @description What the agent would receive */
      output: unknown;
    };
    ToolCall: {
      /** Format: uuid */
      id: string;
      tool: string;
      toolVersion: number;
      /** Format: uuid */
      runId: string | null;
      /** Format: uuid */
      actionId: string | null;
      audience: components['schemas']['Audience'];
      principalKind: string;
      /** Format: uuid */
      principalId: string | null;
      arguments: {
        [key: string]: unknown;
      };
      /** @enum {string} */
      outcome: 'succeeded' | 'refused' | 'pending' | 'failed';
      refusedBy: string | null;
      hostStatus: number | null;
      durationMs: number;
      test: boolean;
      /** Format: date-time */
      createdAt: Date | string;
    };
    ToolCallPage: {
      items: components['schemas']['ToolCall'][];
      nextCursor: string | null;
    };
    AuditEntry: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      actorKind: 'visitor' | 'customer' | 'staff' | 'api_key' | 'agent' | 'system';
      /** Format: uuid */
      actorId: string | null;
      actorLabel: string | null;
      /** Format: uuid */
      runId: string | null;
      action: string;
      targetKind: string | null;
      /** Format: uuid */
      targetId: string | null;
      changes: unknown;
      /** Format: date-time */
      createdAt: Date | string;
    };
    AuditPage: {
      items: components['schemas']['AuditEntry'][];
      nextCursor: string | null;
    };
    Operand:
      | {
          fact: string;
        }
      | {
          value: unknown;
        };
    Condition:
      | {
          /** @enum {string} */
          op: 'and' | 'or';
          conditions: components['schemas']['Condition'][];
        }
      | {
          /** @constant */
          op: 'not';
          condition: components['schemas']['Condition'];
        }
      | {
          /** @enum {string} */
          op:
            | 'eq'
            | 'ne'
            | 'lt'
            | 'lte'
            | 'gt'
            | 'gte'
            | 'in'
            | 'not_in'
            | 'contains'
            | 'exists'
            | 'within_days'
            | 'older_than_days';
          left: components['schemas']['Operand'];
          right?: components['schemas']['Operand'];
        };
    Procedure: {
      name: string;
      trigger: string;
      enabled: boolean;
      steps: {
        title: string;
        instructions: string;
        /** @description Tools allowed during the step; null allows every tool of the agent */
        tools: string[] | null;
      }[];
      rules: {
        tool: string;
        condition: components['schemas']['Condition'];
        message: string;
        /** @enum {string} */
        onRefusal: 'explain' | 'handover';
      }[];
    };
    HandoverRule:
      | {
          /** @constant */
          kind: 'keyword';
          value: string;
        }
      | {
          /** @constant */
          kind: 'category';
          value: string;
        }
      | {
          /** @constant */
          kind: 'negative_feedback';
        };
    AgentInput: {
      name: string;
      systemPrompt: string;
      maxSteps: number;
      maxTokensPerTurn: number;
      handoverRules: components['schemas']['HandoverRule'][];
      autonomousTicketCategories: string[];
      toolIds: string[];
      collectionIds: string[];
      procedures: components['schemas']['Procedure'][];
    };
    AgentVersion: {
      /** Format: uuid */
      id: string;
      audience: components['schemas']['Audience'];
      version: number;
      published: boolean;
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      publishedAt: Date | string | null;
      config: components['schemas']['AgentInput'];
    };
    SimulationExpectations: {
      calls?: string[];
      forbiddenCalls?: string[];
      refusedCalls?: string[];
      contains?: string[];
      excludes?: string[];
      /** @enum {string} */
      outcome?: 'resolved' | 'handed_over' | 'open';
    };
    SimulationInput: {
      audience: components['schemas']['Audience'];
      name: string;
      transcript: string[] | null;
      persona: {
        description: string;
        goal: string;
      } | null;
      recordedResults: {
        [key: string]: unknown;
      };
      customer: {
        externalId: string;
        attributes?: {
          [key: string]: string | number | boolean;
        };
        language?: string;
      } | null;
      expectations: components['schemas']['SimulationExpectations'];
    };
    Simulation: {
      /** Format: uuid */
      id: string;
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      updatedAt: Date | string;
      case: components['schemas']['SimulationInput'];
    };
    SimulationResult: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      caseId: string;
      /** Format: uuid */
      profileVersionId: string;
      passed: boolean;
      /** Format: date-time */
      createdAt: Date | string;
      trace: {
        messages: {
          /** @enum {string} */
          author: 'user' | 'agent';
          text: string;
        }[];
        calls: {
          tool: string;
          outcome: string;
          reason?: string;
        }[];
        /** @enum {string} */
        outcome: 'resolved' | 'handed_over' | 'open';
        problems: string[];
      };
    };
    Collection: {
      /** Format: uuid */
      id: string;
      name: string;
      description: string | null;
      documentCount?: number;
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      updatedAt: Date | string;
    };
    CollectionInput: {
      name: string;
      description?: string | null;
    };
    /** @enum {string} */
    DocumentStatus: 'draft' | 'published' | 'archived';
    Document: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      collectionId: string;
      externalRef: string | null;
      language: string;
      title: string;
      body: string;
      sourceUrl: string | null;
      status: components['schemas']['DocumentStatus'];
      tags: string[];
      /** Format: date-time */
      publishedAt: Date | string | null;
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      updatedAt: Date | string;
    };
    DocumentPage: {
      items: components['schemas']['Document'][];
      nextCursor: string | null;
    };
    DocumentInput: {
      /** Format: uuid */
      collectionId: string;
      externalRef?: string | null;
      language: string;
      title: string;
      body: string;
      /** @enum {string} */
      format?: 'markdown' | 'text' | 'html';
      /** Format: uri */
      sourceUrl?: string | null;
      tags?: string[];
      status?: components['schemas']['DocumentStatus'];
    };
    Passage: {
      /** Format: uuid */
      documentId: string;
      title: string;
      heading: string | null;
      content: string;
      sourceUrl: string | null;
      score: number;
    };
    Suggestion: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      sourceTicketId: string | null;
      /** Format: uuid */
      sourceGapId: string | null;
      /** Format: uuid */
      collectionId: string;
      language: string;
      title: string;
      body: string;
      /** @enum {string} */
      status: 'pending' | 'accepted' | 'dropped';
      /** @description The text may still hold personal data */
      piiFlagged: boolean;
      /** Format: uuid */
      documentId: string | null;
      /** Format: date-time */
      createdAt: Date | string;
    };
    SuggestionPage: {
      items: components['schemas']['Suggestion'][];
      nextCursor: string | null;
    };
    KnowledgeGap: {
      /** Format: uuid */
      id: string;
      language: string;
      query: string;
      count: number;
      bestScore: number | null;
      /** Format: date-time */
      lastSeenAt: Date | string;
    };
    EmbeddingIndex: {
      /** Format: uuid */
      id: string;
      model: string;
      dimensions: number;
      total: number;
      done: number;
      /** Format: date-time */
      createdAt: Date | string;
    };
    IndexStatus: {
      active: components['schemas']['EmbeddingIndex'] | null;
      building: components['schemas']['EmbeddingIndex'] | null;
      outdated: boolean;
    };
    GeneralSettings: {
      instanceName: string;
      publicBaseUrl: string | null;
      defaultLanguage: string;
      languages: string[];
      corsAllowedOrigins: string[];
      ticketNumberPrefix: string;
      attachmentsToAi: boolean;
      attachmentMaxBytes: number;
      ticketRetentionMonths: number;
      conversationAutocloseHours: number;
      ticketWaitingAutosolveDays: number;
      ticketReopenDays: number;
      actionTtlMinutes: number;
      staffTotpRequired: boolean;
      stepUpMinutes: number;
      ticketOverdueHours: number | null;
      llmMonthlyBudgetMicros: number | null;
      /** @enum {string} */
      captchaProvider: 'none' | 'turnstile' | 'hcaptcha' | 'recaptcha';
      captchaSiteKey: string | null;
      hasCaptchaSecret: boolean;
      managedFields: components['schemas']['ManagedFields'];
    };
    /** @description Fields that the environment of the server sets, with the name of the variable. They cannot be changed here. */
    ManagedFields: {
      [key: string]: string;
    };
    GeneralSettingsInput: {
      instanceName?: string;
      publicBaseUrl?: string | null;
      defaultLanguage?: string;
      languages?: string[];
      corsAllowedOrigins?: string[];
      ticketNumberPrefix?: string;
      attachmentsToAi?: boolean;
      attachmentMaxBytes?: number;
      ticketRetentionMonths?: number;
      conversationAutocloseHours?: number;
      ticketWaitingAutosolveDays?: number;
      ticketReopenDays?: number;
      actionTtlMinutes?: number;
      staffTotpRequired?: boolean;
      stepUpMinutes?: number;
      ticketOverdueHours?: number | null;
      llmMonthlyBudgetMicros?: number | null;
      /** @enum {string} */
      captchaProvider?: 'none' | 'turnstile' | 'hcaptcha' | 'recaptcha';
      captchaSiteKey?: string | null;
      /** @description Write-only: leave it out to keep the stored value, send null to delete it */
      captchaSecret?: string | null;
    };
    DnsCheck: {
      domain: string;
      records: {
        /** @enum {string} */
        kind: 'spf' | 'dkim' | 'dmarc';
        ok: boolean;
        found: string | null;
        advice: string;
      }[];
    };
    EmailSettings: {
      /**
       * @description What carries the emails, chosen in the environment of the server
       * @enum {string}
       */
      driver: 'smtp' | 'http';
      fromAddress: string | null;
      fromName: string | null;
      smtpHost: string | null;
      smtpPort: number | null;
      /** @enum {string} */
      smtpTls: 'none' | 'starttls' | 'tls';
      smtpUsername: string | null;
      hasSmtpPassword: boolean;
      dnsCheck: components['schemas']['DnsCheck'] | null;
      /** Format: date-time */
      dnsCheckedAt: Date | string | null;
      managedFields: components['schemas']['ManagedFields'];
    };
    EmailSettingsInput: {
      /** Format: email */
      fromAddress?: string | null;
      fromName?: string | null;
      smtpHost?: string | null;
      smtpPort?: number | null;
      /** @enum {string} */
      smtpTls?: 'none' | 'starttls' | 'tls';
      smtpUsername?: string | null;
      /** @description Write-only: leave it out to keep the stored value, send null to delete it */
      smtpPassword?: string | null;
    };
    AttributeRule: {
      name: string;
      /** @enum {string} */
      type: 'string' | 'number' | 'boolean';
      allowed?: (string | number | boolean)[];
      /**
       * @description `prompt` gives the value to the model and to the rules, `rules` to the rules only
       * @enum {string}
       */
      use: 'prompt' | 'rules';
    };
    HostSettings: {
      /** @enum {string} */
      tokenAlgorithm: 'HS256' | 'EdDSA';
      hasTokenSecret: boolean;
      tokenPublicKey: string | null;
      tokenIssuer: string | null;
      tokenAudience: string | null;
      customerAttributes: components['schemas']['AttributeRule'][];
      managedFields: components['schemas']['ManagedFields'];
    };
    HostSettingsInput: {
      /** @enum {string} */
      tokenAlgorithm?: 'HS256' | 'EdDSA';
      /** @description Write-only: leave it out to keep the stored value, send null to delete it */
      tokenSecret?: string | null;
      tokenPublicKey?: string | null;
      tokenIssuer?: string | null;
      tokenAudience?: string | null;
      customerAttributes?: components['schemas']['AttributeRule'][];
    };
    ThemeInput: {
      colors?: {
        light?: components['schemas']['ThemeColors'];
        dark?: components['schemas']['ThemeColors'];
      };
      font?: string | null;
      /** @enum {string} */
      defaultMode?: 'system' | 'light' | 'dark' | 'high_contrast';
    };
    EmailLogEntry: {
      /** Format: uuid */
      id: string;
      kind: string;
      /** @enum {string} */
      status: 'queued' | 'sent' | 'failed';
      /** Format: uuid */
      recipientCustomerId: string | null;
      /** Format: uuid */
      recipientStaffId: string | null;
      language: string;
      /** Format: uuid */
      ticketId: string | null;
      attempts: number;
      lastError: string | null;
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      sentAt: Date | string | null;
    };
    EmailLogPage: {
      items: components['schemas']['EmailLogEntry'][];
      nextCursor: string | null;
    };
    /** @enum {string} */
    LlmTask: 'agent' | 'guard' | 'summary' | 'embedding' | 'simulation';
    LlmCapabilities: {
      chat: boolean;
      streaming: boolean;
      tools: boolean;
      parallelTools: boolean;
      structured: boolean;
      embeddings: boolean;
    };
    LlmProvider: {
      /** Format: uuid */
      id: string;
      name: string;
      /** @enum {string} */
      kind: 'openai' | 'anthropic';
      baseUrl: string;
      /** @enum {string|null} */
      apiStyle: 'responses' | 'chat_completions' | null;
      hasApiKey: boolean;
      dpaUrl: string | null;
      capabilities: {
        [key: string]: components['schemas']['LlmCapabilities'];
      } | null;
      /** Format: date-time */
      testedAt: Date | string | null;
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      updatedAt: Date | string;
    };
    LlmProviderInput: {
      name: string;
      /** @enum {string} */
      kind: 'openai' | 'anthropic';
      /** Format: uri */
      baseUrl: string;
      /** @enum {string|null} */
      apiStyle?: 'responses' | 'chat_completions' | null;
      /** @description Write-only: leave it out to keep the stored value, send null to delete it */
      apiKey?: string | null;
      /** Format: uri */
      dpaUrl?: string | null;
    };
    /** @description Prices are in millionths of the currency per million tokens */
    TaskModelInput: {
      /** Format: uuid */
      providerId: string;
      model: string;
      inputPriceMicros: number | null;
      outputPriceMicros: number | null;
      /** Format: uuid */
      fallbackProviderId?: string | null;
      fallbackModel?: string | null;
      fallbackInputPriceMicros?: number | null;
      fallbackOutputPriceMicros?: number | null;
    };
    TaskModel: {
      task: components['schemas']['LlmTask'];
      /** Format: uuid */
      providerId: string;
      model: string;
      inputPriceMicros: number | null;
      outputPriceMicros: number | null;
      /** Format: uuid */
      fallbackProviderId: string | null;
      fallbackModel: string | null;
      fallbackInputPriceMicros: number | null;
      fallbackOutputPriceMicros: number | null;
    };
    /** @enum {string} */
    WebhookEvent:
      | 'conversation.resolved'
      | 'handover.requested'
      | 'ticket.created'
      | 'ticket.solved'
      | 'ticket.overdue'
      | 'action.executed'
      | 'action.rejected'
      | 'email.sent';
    Webhook: {
      /** Format: uuid */
      id: string;
      url: string;
      events: components['schemas']['WebhookEvent'][];
      active: boolean;
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      updatedAt: Date | string;
    };
    WebhookDelivery: {
      /** Format: uuid */
      id: string;
      event: string;
      payload: {
        [key: string]: unknown;
      };
      /** @enum {string} */
      status: 'queued' | 'delivered' | 'failed';
      attempts: number;
      lastStatusCode: number | null;
      lastError: string | null;
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      deliveredAt: Date | string | null;
    };
    WebhookDeliveryPage: {
      items: components['schemas']['WebhookDelivery'][];
      nextCursor: string | null;
    };
    Resolution: {
      name: string;
      started: number;
      confirmed: number;
      handedOver: number;
      unconfirmed: number;
      resolutionRate: number | null;
      handoverRate: number | null;
    };
    Opinions: {
      helpful: number;
      notHelpful: number;
    };
    Report: {
      /** Format: date */
      from: string;
      /** Format: date */
      to: string;
      overall: components['schemas']['Resolution'];
      byProfile: components['schemas']['Resolution'][];
      byProcedure: components['schemas']['Resolution'][];
      actions: {
        tool: string;
        proposed: number;
        confirmed: number;
        executed: number;
        rejected: number;
        failed: number;
      }[];
      /** @description Times in seconds */
      ticketTimes: {
        category: string;
        solvedBy: string | null;
        tickets: number;
        firstResponseMedian: number | null;
        firstResponseP90: number | null;
        resolutionMedian: number | null;
        resolutionP90: number | null;
      }[];
      ticketsCreated: number;
      ticketsReopened: number;
      ratings: {
        answers: components['schemas']['Opinions'];
        tickets: components['schemas']['Opinions'];
      };
      gaps: components['schemas']['KnowledgeGap'][];
    };
    UsageRow: {
      /** Format: date */
      day: string;
      task: string;
      provider: string;
      model: string;
      principalKind: string;
      calls: number;
      failedCalls: number;
      inputTokens: number;
      outputTokens: number;
      costMicros: number;
    };
    Topic: {
      /** Format: uuid */
      id: string;
      name: string;
      description: string | null;
      /** @enum {string} */
      status: 'suggested' | 'active' | 'merged' | 'dropped';
      /** Format: uuid */
      mergedIntoId: string | null;
      /** Format: date-time */
      createdAt: Date | string;
    };
    TopicFigures: {
      name: string;
      /** Format: uuid */
      topicId: string | null;
      started: number;
      confirmed: number;
      handedOver: number;
      unconfirmed: number;
      resolutionRate: number | null;
      handoverRate: number | null;
      samples: {
        /** Format: uuid */
        id: string;
        label: string;
        subject: string | null;
      }[];
    };
    PrivacyRequest: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      kind: 'export' | 'erasure';
      /** @enum {string} */
      status: 'queued' | 'done' | 'failed';
      /** Format: date-time */
      archiveExpiresAt: Date | string | null;
      /** Format: date-time */
      createdAt: Date | string;
      /** Format: date-time */
      completedAt: Date | string | null;
    };
  };
  responses: {
    /** @description The request failed */
    Problem: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
  };
  parameters: never;
  requestBodies: never;
  headers: never;
  pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
  getPublicConfig: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PublicConfig'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getLogo: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'image/*': string;
        };
      };
      default: components['responses']['Problem'];
    };
  };
  openFile: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        token: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/octet-stream': string;
        };
      };
      default: components['responses']['Problem'];
    };
  };
  contactSupport: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** Format: email */
          email: string;
          message: string;
          captchaToken?: string;
        };
      };
    };
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  signInStaff: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SignIn'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['StaffSession'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  acceptInvitation: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['InvitationAcceptance'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['StaffSession'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  startCustomerSession: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          token: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CustomerSession'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  startVisitorSession: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          language?: string;
          captchaToken?: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AccessToken'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  refreshSession: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          refreshToken: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Tokens'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  revokeSession: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          refreshToken: string;
        };
      };
    };
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  stepUp: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['StepUp'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AccessToken'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getMe: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Me'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  changePassword: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          current: string;
          next: string;
        };
      };
    };
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  startTotp: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            secret: string;
            url: string;
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  disableTotp: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  confirmTotp: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          code: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            recoveryCodes: string[];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listStaff: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Staff'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createStaff: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** Format: email */
          email: string;
          name: string;
          role: components['schemas']['Role'];
          language: string;
        };
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            staff: components['schemas']['Staff'];
            invitation: components['schemas']['OneTimeLink'];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  updateStaff: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          name?: string;
          role?: components['schemas']['Role'];
          active?: boolean;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Staff'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  inviteStaff: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OneTimeLink'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listApiKeys: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['ApiKey'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createApiKey: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          name: string;
          scopes: components['schemas']['ApiScope'][];
          /** Format: date-time */
          expiresAt?: Date | string | null;
        };
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            key: components['schemas']['ApiKey'];
            secret: string;
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  revokeApiKey: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  startConversation: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          language?: string;
          /**
           * Format: uuid
           * @description A ticket of the customer to go on with
           */
          ticketId?: string;
          /** @description For administrators: try a version without changing any data */
          preview?: {
            /** Format: uuid */
            agentVersionId: string;
            /** Format: uuid */
            customerId?: string;
          };
        };
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ConversationState'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  sendMessage: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          state: components['schemas']['SealedState'];
          text: string;
          attachmentIds?: string[];
        };
      };
    };
    responses: {
      /** @description Stream of events */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'text/event-stream': components['schemas']['AgentEvent'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  sendToolResult: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          state: components['schemas']['SealedState'];
          callId: string;
          ok: boolean;
          data?: unknown;
        };
      };
    };
    responses: {
      /** @description Stream of events */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'text/event-stream': components['schemas']['AgentEvent'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  answerResolution: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          state: components['schemas']['SealedState'];
          solved: boolean;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ConversationState'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  requestHandover: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          state: components['schemas']['SealedState'];
          reason?: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            state: components['schemas']['SealedState'];
            conversation: components['schemas']['Conversation'];
            /** Format: uuid */
            ticketId: string;
            ticketLabel: string;
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  rateAnswer: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          state: components['schemas']['SealedState'];
          /** Format: uuid */
          messageId: string;
          helpful: boolean;
          comment?: string;
        };
      };
    };
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  listActions: {
    parameters: {
      query?: {
        status?: components['schemas']['ActionStatus'];
        limit?: number;
        cursor?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['ActionCard'][];
            nextCursor: string | null;
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getAction: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ActionCard'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  confirmAction: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          state?: components['schemas']['SealedState'];
        };
      };
    };
    responses: {
      /** @description Stream of events */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'text/event-stream': components['schemas']['AgentEvent'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  cancelAction: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          state?: components['schemas']['SealedState'];
        };
      };
    };
    responses: {
      /** @description Stream of events */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'text/event-stream': components['schemas']['AgentEvent'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  approveAction: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ActionCard'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  rejectAction: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          reason: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ActionCard'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listTickets: {
    parameters: {
      query?: {
        tab?: 'waiting' | 'approvals' | 'overdue' | 'all';
        status?: components['schemas']['TicketStatus'];
        /** @description An ID, `me` or `none` */
        assignee?: string;
        categoryId?: string;
        topicId?: string;
        customerId?: string;
        language?: string;
        q?: string;
        limit?: number;
        cursor?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['TicketPage'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createTicket: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['NewTicket'];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Ticket'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getTicket: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['TicketDetails'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  updateTicket: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** Format: uuid */
          categoryId?: string;
          subject?: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Ticket'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  replyToTicket: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          body: string;
          internal?: boolean;
          attachmentIds?: string[];
        };
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['TicketMessage'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  setTicketStatus: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          status: components['schemas']['TicketStatus'];
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Ticket'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  assignTicket: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** Format: uuid */
          staffId: string | null;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Ticket'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  mergeTicket: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** Format: uuid */
          intoId: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Ticket'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  rateTicket: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RatingInput'];
      };
    };
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  requestDraft: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  sendDraft: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
        messageId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          body: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['TicketMessage'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  dropDraft: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
        messageId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  followTicket: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Stream of events */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'text/event-stream': components['schemas']['LiveUpdate'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getInboxCounts: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            waiting: number;
            approvals: number;
            overdue: number;
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  followInbox: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Stream of events */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'text/event-stream': components['schemas']['LiveUpdate'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listCategories: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Category'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createCategory: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CategoryInput'];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Category'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  updateCategory: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CategoryInput'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Category'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listSavedReplies: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['SavedReply'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createSavedReply: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SavedReplyInput'];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SavedReply'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  updateSavedReply: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SavedReplyInput'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SavedReply'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  deleteSavedReply: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  renderSavedReply: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** Format: uuid */
          ticketId: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            body: string;
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  uploadAttachment: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'multipart/form-data': {
          /** Format: binary */
          file: string;
        };
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Attachment'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createFileLink: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            path: string;
            /** Format: date-time */
            expiresAt: Date | string;
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listCustomers: {
    parameters: {
      query?: {
        q?: string;
        limit?: number;
        cursor?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CustomerPage'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getCustomer: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Customer'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listConnectors: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Connector'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createConnector: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ConnectorInput'];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            connector: components['schemas']['Connector'];
            /** @description Shown once, in Base64. The host checks with it the HS256 token of the `Escale-Assertion` header */
            assertionKey: string;
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  updateConnector: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          name?: string;
          baseUrl?: string | null;
          allowPrivateNetwork?: boolean;
          /** @description Sent as it is in the header: write the scheme too, such as `Bearer abc`. Write-only: leave it out to keep the stored value, send null to delete it */
          credential?: string | null;
          credentialHeader?: string | null;
          /** @description Write-only: leave it out to keep the stored value, send null to delete it */
          readDatabaseUrl?: string | null;
          /** @description Write-only: leave it out to keep the stored value, send null to delete it */
          writeDatabaseUrl?: string | null;
          timeoutMs?: number;
          active?: boolean;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Connector'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getDatabaseSchema: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DatabaseSchema'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  suggestDataPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DataPolicySuggestion'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listDataPolicies: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['DataPolicySummary'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createDataPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['DataPolicyInput'];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DataPolicyReview'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getDataPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DataPolicyReview'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  publishDataPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DataPolicyReview'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listTools: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Tool'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  saveTool: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ToolDraft'];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ToolVersion'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getTool: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ToolDetails'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  enableTool: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          enabled: boolean;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Tool'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  publishTool: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
        versionId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ToolVersion'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  testTool: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ToolTest'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ToolTestResult'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listAgentVersions: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        audience: components['schemas']['Audience'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['AgentVersion'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  saveAgent: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        audience: components['schemas']['Audience'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['AgentInput'];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AgentVersion'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getAgentVersion: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AgentVersion'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  publishAgent: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** @description Why it is published in spite of a failing simulation; audited */
          override?: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            version: components['schemas']['AgentVersion'];
            results: components['schemas']['SimulationResult'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listSimulationResults: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['SimulationResult'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  runSimulations: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          caseIds?: string[];
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['SimulationResult'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listSimulations: {
    parameters: {
      query?: {
        audience?: components['schemas']['Audience'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Simulation'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createSimulation: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SimulationInput'];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Simulation'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  updateSimulation: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SimulationInput'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Simulation'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  deleteSimulation: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  listCollections: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Collection'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createCollection: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CollectionInput'];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Collection'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  deleteCollection: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  updateCollection: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          name?: string;
          description?: string | null;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Collection'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listDocuments: {
    parameters: {
      query?: {
        collectionId?: string;
        language?: string;
        status?: components['schemas']['DocumentStatus'];
        q?: string;
        limit?: number;
        cursor?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DocumentPage'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  saveDocuments: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          documents: components['schemas']['DocumentInput'][];
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Document'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getDocument: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Document'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  deleteDocument: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  updateDocument: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** Format: uuid */
          collectionId?: string;
          title?: string;
          body?: string;
          status?: components['schemas']['DocumentStatus'];
          tags?: string[];
          /** Format: uri */
          sourceUrl?: string | null;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Document'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  searchKnowledge: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          query: string;
          language: string;
          collectionIds?: string[];
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            passages: components['schemas']['Passage'][];
            isGap: boolean;
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listSuggestions: {
    parameters: {
      query?: {
        status?: 'pending' | 'accepted' | 'dropped';
        limit?: number;
        cursor?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SuggestionPage'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  acceptSuggestion: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          title?: string;
          body?: string;
          /** Format: uuid */
          collectionId?: string;
          /** @enum {string} */
          status?: 'draft' | 'published';
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Document'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  dropSuggestion: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  listGaps: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['KnowledgeGap'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  dropGap: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  getIndexStatus: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['IndexStatus'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  rebuildIndex: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  getGeneralSettings: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['GeneralSettings'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  updateGeneralSettings: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['GeneralSettingsInput'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['GeneralSettings'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getEmailSettings: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['EmailSettings'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  updateEmailSettings: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['EmailSettingsInput'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['EmailSettings'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getHostSettings: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['HostSettings'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  updateHostSettings: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['HostSettingsInput'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['HostSettings'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  updateTheme: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ThemeInput'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Theme'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  setLogo: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'multipart/form-data': {
          /** Format: binary */
          file: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Theme'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  deleteLogo: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Theme'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  sendTestEmail: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  checkEmailDomain: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          dkimSelector?: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DnsCheck'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listEmails: {
    parameters: {
      query?: {
        status?: 'queued' | 'sent' | 'failed';
        ticketId?: string;
        limit?: number;
        cursor?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['EmailLogPage'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listLlmProviders: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['LlmProvider'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createLlmProvider: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['LlmProviderInput'];
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['LlmProvider'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  deleteLlmProvider: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  updateLlmProvider: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          name?: string;
          /** Format: uri */
          baseUrl?: string;
          /** @enum {string|null} */
          apiStyle?: 'responses' | 'chat_completions' | null;
          /** @description Write-only: leave it out to keep the stored value, send null to delete it */
          apiKey?: string | null;
          /** Format: uri */
          dpaUrl?: string | null;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['LlmProvider'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  testLlmModel: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          model: string;
          embeddings?: boolean;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['LlmCapabilities'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listTaskModels: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['TaskModel'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  setTaskModel: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        task: components['schemas']['LlmTask'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['TaskModelInput'];
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['TaskModel'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  removeTaskModel: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        task: components['schemas']['LlmTask'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  listWebhooks: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Webhook'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createWebhook: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          url: string;
          events: components['schemas']['WebhookEvent'][];
        };
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            webhook: components['schemas']['Webhook'];
            secret: string;
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  deleteWebhook: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Done */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      default: components['responses']['Problem'];
    };
  };
  updateWebhook: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          url?: string;
          events?: components['schemas']['WebhookEvent'][];
          active?: boolean;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Webhook'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  testWebhook: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['WebhookDelivery'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listWebhookDeliveries: {
    parameters: {
      query?: {
        limit?: number;
        cursor?: string;
      };
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['WebhookDeliveryPage'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getReport: {
    parameters: {
      query: {
        from: string;
        to: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Report'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getUsage: {
    parameters: {
      query: {
        from: string;
        to: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['UsageRow'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listTopics: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Topic'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createTopic: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          name: string;
          description?: string | null;
        };
      };
    };
    responses: {
      /** @description Success */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Topic'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getTopicFigures: {
    parameters: {
      query: {
        from: string;
        to: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['TopicFigures'][];
          };
        };
      };
      default: components['responses']['Problem'];
    };
  };
  updateTopic: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          name?: string;
          description?: string | null;
          /** @enum {string} */
          status?: 'active' | 'dropped';
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Topic'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  mergeTopic: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** Format: uuid */
          intoId: string;
        };
      };
    };
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Topic'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listAuditLog: {
    parameters: {
      query?: {
        actorId?: string;
        action?: string;
        targetId?: string;
        limit?: number;
        cursor?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AuditPage'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  listToolCalls: {
    parameters: {
      query?: {
        customerId?: string;
        tool?: string;
        outcome?: 'succeeded' | 'refused' | 'pending' | 'failed';
        limit?: number;
        cursor?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ToolCallPage'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  createPrivacyRequest: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** @enum {string} */
          kind: 'export' | 'erasure';
          customerExternalId: string;
        };
      };
    };
    responses: {
      /** @description Success */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PrivacyRequest'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getPrivacyRequest: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PrivacyRequest'];
        };
      };
      default: components['responses']['Problem'];
    };
  };
  getPrivacyArchive: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Success */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/octet-stream': string;
        };
      };
      default: components['responses']['Problem'];
    };
  };
}
