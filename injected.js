(function installNetworkHooks() {
  if (window.__leetsyncAutoPushPageHooked) {
    log("page hooks already installed");
    return;
  }

  window.__leetsyncAutoPushPageHooked = true;
  log("installing network hooks");

  const originalFetch = window.fetch;
  const originalXHROpen = XMLHttpRequest.prototype.open;
  const originalXHRSend = XMLHttpRequest.prototype.send;

  window.fetch = async function wrappedFetch(input, init) {
    const request = await normalizeFetchRequest(input, init);
    const submitPayload = parseSubmitRequest(request.url, request.body);
    const checkPayload = parseCheckRequest(request.url);

    if (submitPayload) {
      log("detected fetch submit request", {
        problem: submitPayload.problem,
        language: submitPayload.language
      });
    }

    if (checkPayload) {
      log("detected fetch result poll", checkPayload);
    }

    const response = await originalFetch.apply(this, arguments);

    if (submitPayload) {
      void handleSubmitResponse(response.clone(), submitPayload);
    }

    if (checkPayload) {
      void handleCheckResponse(response.clone(), checkPayload);
    }

    return response;
  };

  XMLHttpRequest.prototype.open = function wrappedOpen(method, url) {
    this.__leetsyncRequest = {
      method,
      url
    };
    return originalXHROpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function wrappedSend(body) {
    const request = this.__leetsyncRequest || {};
    const submitPayload = parseSubmitRequest(request.url, body);
    const checkPayload = parseCheckRequest(request.url);

    if (submitPayload) {
      log("detected xhr submit request", {
        problem: submitPayload.problem,
        language: submitPayload.language
      });
    }

    if (checkPayload) {
      log("detected xhr result poll", checkPayload);
    }

    if (submitPayload || checkPayload) {
      this.addEventListener("load", () => {
        if (submitPayload) {
          handleSubmitResponseBody(this.responseText, submitPayload);
        }

        if (checkPayload) {
          handleCheckResponseBody(this.responseText, checkPayload);
        }
      });
    }

    return originalXHRSend.apply(this, arguments);
  };

  async function handleSubmitResponse(response, submitPayload) {
    try {
      const data = await response.json();
      log("parsed submit response", data);
      emitSubmitPayload(data, submitPayload);
    } catch (error) {
      log("failed to parse submit response", { error: error.message });
    }
  }

  function handleSubmitResponseBody(text, submitPayload) {
    try {
      const data = JSON.parse(text);
      log("parsed xhr submit response", data);
      emitSubmitPayload(data, submitPayload);
    } catch (error) {
      log("failed to parse xhr submit response", { error: error.message });
    }
  }

  function emitSubmitPayload(responseData, submitPayload) {
    const submissionId =
      responseData?.data?.submit?.submissionId ||
      responseData?.data?.submit?.submission_id ||
      responseData?.submissionId ||
      responseData?.submission_id;

    if (!submissionId) {
      log("submit response missing submission id", responseData);
      return;
    }

    log("emitting submit payload", {
      submissionId: String(submissionId),
      problem: submitPayload.problem,
      language: submitPayload.language
    });

    emit("LEETCODE_SUBMIT", {
      submissionId: String(submissionId),
      code: submitPayload.code,
      language: submitPayload.language,
      problem: submitPayload.problem
    });
  }

  async function handleCheckResponse(response, checkPayload) {
    try {
      const data = await response.json();
      log("parsed check response", data);
      emitCheckPayload(data, checkPayload);
    } catch (error) {
      log("failed to parse check response", { error: error.message });
    }
  }

  function handleCheckResponseBody(text, checkPayload) {
    try {
      const data = JSON.parse(text);
      log("parsed xhr check response", data);
      emitCheckPayload(data, checkPayload);
    } catch (error) {
      log("failed to parse xhr check response", { error: error.message });
    }
  }

  function emitCheckPayload(responseData, checkPayload) {
    const state = String(responseData?.state || "").toUpperCase();
    const statusMessage = String(responseData?.status_msg || "").toLowerCase();
    const accepted =
      statusMessage === "accepted" ||
      Boolean(responseData?.status_code === 10) ||
      (state === "SUCCESS" && statusMessage === "accepted");

    if (!accepted) {
      log("submission not accepted yet", {
        submissionId: checkPayload.submissionId,
        state,
        statusMessage,
        statusCode: responseData?.status_code
      });
      return;
    }

    log("submission accepted; emitting accepted event", {
      submissionId: checkPayload.submissionId
    });

    emit("LEETCODE_ACCEPTED", {
      submissionId: checkPayload.submissionId
    });
  }
})();

async function normalizeFetchRequest(input, init) {
  if (typeof input === "string") {
    return {
      url: input,
      body: normalizeRequestBody(init?.body)
    };
  }

  const bodyFromInit = normalizeRequestBody(init?.body);

  if (bodyFromInit !== null) {
    return {
      url: input?.url || "",
      body: bodyFromInit
    };
  }

  const bodyFromRequest = await readRequestBody(input);

  return {
    url: input?.url || "",
    body: bodyFromRequest
  };
}

function parseSubmitRequest(url, body) {
  const normalizedUrl = String(url || "");
  const isGraphQL = normalizedUrl.includes("/graphql");
  const isSubmitEndpoint = /\/submit\/?$/.test(normalizedUrl);

  if (!isGraphQL && !isSubmitEndpoint) {
    return null;
  }

  const payload = parseRequestBody(body);

  if (!payload) {
    return null;
  }

  const operationName = String(payload.operationName || "").toLowerCase();
  const query = String(payload.query || "").toLowerCase();
  const variables = payload.variables || payload;
  const typedCode = variables.typedCode || variables.typed_code;
  const language =
    variables.lang ||
    variables.langSlug ||
    variables.language ||
    variables.lang_slug;
  const looksLikeSubmitPayload = Boolean(typedCode);

  if (
    isGraphQL &&
    operationName !== "submit" &&
    !query.includes("submit") &&
    !looksLikeSubmitPayload
  ) {
    return null;
  }

  if (!typedCode) {
    log("graphql request matched submit heuristics but had no code", {
      operationName,
      querySnippet: query.slice(0, 80)
    });
    return null;
  }

  if (isSubmitEndpoint) {
    log("detected submit request via submit endpoint", {
      language: language || "",
      questionId: String(variables.question_id || variables.questionId || "").trim()
    });
  } else if (operationName !== "submit" && !query.includes("submit")) {
    log("detected submit request via typedCode heuristic", {
      operationName,
      language: language || "",
      hasTitleSlug: Boolean(
        variables.titleSlug || variables.questionSlug || variables.question_slug
      )
    });
  }

  return {
    code: typedCode,
    language: language || "",
    problem: readProblemMetadata(variables)
  };
}

function parseCheckRequest(url) {
  const match = String(url || "").match(/\/submissions\/detail\/([^/]+)\/check\/?$/);

  if (!match) {
    return null;
  }

  return {
    submissionId: String(match[1])
  };
}

function parseRequestBody(body) {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    return body;
  }

  if (typeof body !== "string" || !body.trim()) {
    return null;
  }

  try {
    return JSON.parse(body);
  } catch (error) {
    return null;
  }
}

function normalizeRequestBody(body) {
  if (body == null) {
    return null;
  }

  if (typeof body === "string") {
    return body;
  }

  if (body instanceof URLSearchParams) {
    return body.toString();
  }

  return null;
}

async function readRequestBody(input) {
  if (typeof Request === "undefined" || !(input instanceof Request)) {
    return null;
  }

  try {
    return await input.clone().text();
  } catch (error) {
    log("failed to read request body from Request object", {
      error: error.message
    });
    return null;
  }
}

function readProblemMetadata(variables) {
  const titleFromTitleTag = String(document.title || "")
    .replace(/\s*-\s*LeetCode\s*$/i, "")
    .trim();
  const headingText = readHeadingText();
  const candidateTitle = titleFromTitleTag || headingText;
  const parsed = parseFrontendTitle(candidateTitle);
  const slugMatch = window.location.pathname.match(/^\/problems\/([^/]+)/);

  return {
    frontendId:
      parsed.frontendId ||
      String(
        variables.frontendQuestionId ||
          variables.frontend_question_id ||
          variables.questionId ||
          variables.question_id ||
          ""
      ).trim(),
    title: parsed.title || extractPlainTitle(candidateTitle),
    slug:
      String(
        variables.titleSlug ||
          variables.questionSlug ||
          variables.question_slug ||
          slugMatch?.[1] ||
          ""
      ).trim()
  };
}

function readHeadingText() {
  const selectors = [
    '[data-cy="question-title"]',
    'a[href^="/problems/"]',
    "h1"
  ];

  for (const selector of selectors) {
    const element = document.querySelector(selector);

    if (element?.textContent?.trim()) {
      return element.textContent.trim();
    }
  }

  return "";
}

function parseFrontendTitle(value) {
  const normalized = String(value || "").trim();
  const match = normalized.match(/^(\d+)\.\s+(.+)$/);

  if (!match) {
    return {
      frontendId: "",
      title: normalized
    };
  }

  return {
    frontendId: match[1],
    title: match[2]
  };
}

function extractPlainTitle(value) {
  const normalized = String(value || "").trim();
  return normalized.replace(/^\d+\.\s+/, "");
}

function emit(type, payload) {
  log("posting page event", { type, payload });
  window.postMessage(
    {
      source: "leetsync-auto-push-page",
      type,
      payload
    },
    window.location.origin
  );
}

function log(message, details) {
  if (details === undefined) {
    console.info(`[LeetSync Auto Push][page] ${message}`);
    return;
  }

  console.info(`[LeetSync Auto Push][page] ${message}`, details);
}
