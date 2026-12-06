sap.ui.define([], function () {
    "use strict";

    /**
     * What the backend can actually do today.
     *
     * The app is built ahead of the backend, so every call that does not exist yet is
     * simulated. Each switch below can be flipped on its own as the corresponding
     * piece lands in the Gateway; nothing else in the app has to change.
     *
     * Creating the purchase requisition is not behind a switch: it is always the real
     * PUT AIPrSet('<Guid>') (AIPRSET_UPDATE_ENTITY -> ZMM_AI_PR_CREATE), sent from
     * Main.controller._createRequisition.
     *
     * The AI extraction itself runs asynchronously in the backend (Workato); the app
     * only uploads and then follows the request through AIPrSet.
     */
    var backend = {

        /**
         * true  -> the supplier value help searches ZMM_AI_PR_SRV/SupplierSet on the server
         *          (GET SupplierSet?search=...&$top=100).
         * false -> it searches mockdata/SupplierSet.json in the browser.
         */
        SUPPLIER_SET: true,

        /**
         * true  -> the PDF is posted to ZBC_TOOLS_SRV/FileSet (CREATE_STREAM), the same
         *          service zmm_pim uploads its DMS files to, with the slug
         *          "<file name>@@AI_PR@@<Lifnr>@@<Aufnr>".
         * false -> the upload is simulated and returns a fake document id.
         *
         * On since 2026-11-30 - CREATE_STREAM handles the AI_PR object type.
         */
        UPLOAD_SERVICE: true,

        /**
         * true  -> the request list reads ZMM_AI_PR_SRV/AIPrSet?$top=100.
         * false -> it reads mockdata/AIPrSet.json.
         */
        AIPR_SET: true,

        /**
         * true  -> review reads ZMM_AI_PR_SRV/AIPrSet('<Guid>') and its JsonData.
         * false -> review takes the list row and mockdata/aiResponse.json as JsonData.
         *
         * On since 2026-12-02 - AIPRSET_GET_ENTITY returns JsonData.
         */
        AIPR_DETAIL: true,

        /** Object type sent as the second slug segment and as the "ob" header */
        UPLOAD_OBJECT: "AI_PR",

        /** How long a simulated call takes, so the processing states can be seen */
        MOCK_DELAY_MS: 1500
    };

    return backend;
});
