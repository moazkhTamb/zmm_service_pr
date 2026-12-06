sap.ui.define([
    "sap/ui/thirdparty/jquery",
    "./backend"
], function (jQuery, backend) {
    "use strict";

    /**
     * Every call that is not a plain OData read lives here, real or simulated, so the
     * mocks can be replaced one by one without touching the controller.
     *
     * All functions take { success, error } callbacks; error receives a message text.
     */

    var MOCK_PATH = "zmmaipr/mockdata/";

    function loadMock(sFile, fnSuccess, fnError) {
        jQuery.ajax({
            url: sap.ui.require.toUrl(MOCK_PATH + sFile),
            dataType: "json",
            success: fnSuccess,
            error: function () {
                fnError("Mock data " + sFile + " could not be loaded.");
            }
        });
    }

    function later(fnCallback) {
        setTimeout(fnCallback, backend.MOCK_DELAY_MS);
    }

    /**
     * The text of a Gateway error, JSON or XML.
     *
     * A message added to the message container (e.g. the ERROR text CREATE_STREAM
     * hands to FILESET_GET_ENTITY) arrives in innererror/errordetails, while
     * message.value may only hold a generic exception text - so the details win.
     * @param {object} oXhr the failed request
     * @returns {string} the backend message, or the HTTP status text
     */
    function readError(oXhr) {
        var sText = oXhr.responseText || "";
        var aMessages = [];
        var oError;
        var oXml;

        try {
            oError = JSON.parse(sText).error;
            ((oError.innererror && oError.innererror.errordetails) || []).forEach(function (oDetail) {
                if (oDetail.message && oDetail.severity !== "info" && aMessages.indexOf(oDetail.message) === -1) {
                    aMessages.push(oDetail.message);
                }
            });
            return aMessages.join("\n") || oError.message.value;
        } catch (oJsonError) {
            // not JSON - try the XML error document
        }

        try {
            oXml = new DOMParser().parseFromString(sText, "application/xml");
            Array.prototype.forEach.call(oXml.getElementsByTagName("errordetail"), function (oDetail) {
                var oMessage = oDetail.getElementsByTagName("message")[0];
                if (oMessage && oMessage.textContent && aMessages.indexOf(oMessage.textContent) === -1) {
                    aMessages.push(oMessage.textContent);
                }
            });
            if (!aMessages.length && oXml.getElementsByTagName("message")[0]) {
                aMessages.push(oXml.getElementsByTagName("message")[0].textContent);
            }
        } catch (oXmlError) {
            // neither JSON nor XML
        }

        return aMessages.join("\n") || oXhr.statusText || String(oXhr.status);
    }

    // FileSet returns this ID when CREATE_STREAM did not store anything
    var EMPTY_GUID = /^0{8}-0{4}-0{4}-0{4}-0{12}$/;

    return {

        /**
         * Simulated SupplierSet search, used while backend.SUPPLIER_SET is false.
         * Matches supplier number, name and tax number, like the server search.
         * @param {string} sQuery search text, at least 2 characters
         * @param {int} iTop maximum number of results
         * @param {object} mHandlers { success(aSuppliers), error(sMessage) }
         */
        searchSuppliers: function (sQuery, iTop, mHandlers) {
            var sNeedle = sQuery.toUpperCase();

            loadMock("SupplierSet.json", function (aSuppliers) {
                var aHits = aSuppliers.filter(function (oSupplier) {
                    return [oSupplier.Lifnr, oSupplier.Name1, oSupplier.Name2, oSupplier.Stcd1].some(function (sValue) {
                        return (sValue || "").toUpperCase().indexOf(sNeedle) !== -1;
                    });
                });
                mHandlers.success(aHits.slice(0, iTop));
            }, mHandlers.error);
        },

        /**
         * Uploads the quotation PDF through the existing CREATE_STREAM of
         * ZBC_TOOLS_SRV/FileSet - the same call zmm_pim makes, with
         * slug "<file name>@@AI_PR@@<Lifnr>@@<Aufnr>" and header ob: AI_PR.
         * The backend creates the AIPrSet request and starts the AI extraction on
         * its own; the app does not wait for it.
         * @param {File} oFile the PDF
         * @param {object} mSettings { serviceUrl, lifnr, aufnr, success(sDocumentId), error(sMessage) }
         */
        upload: function (oFile, mSettings) {
            var sServiceUrl = mSettings.serviceUrl;

            if (!backend.UPLOAD_SERVICE) {
                later(function () {
                    mSettings.success("MOCK-" + Date.now());
                });
                return;
            }

            // a POST needs a CSRF token of the same Gateway session
            jQuery.ajax({
                url: sServiceUrl,
                type: "GET",
                headers: {
                    "X-CSRF-Token": "Fetch"
                },
                success: function (oData, sStatus, oTokenXhr) {
                    jQuery.ajax({
                        url: sServiceUrl + "FileSet",
                        type: "POST",
                        data: oFile,
                        processData: false,
                        contentType: oFile.type || "application/pdf",
                        dataType: "json",
                        headers: {
                            "X-CSRF-Token": oTokenXhr.getResponseHeader("X-CSRF-Token"),
                            "slug": [encodeURI(oFile.name), backend.UPLOAD_OBJECT,
                                mSettings.lifnr, encodeURI(mSettings.aufnr)].join("@@"),
                            "ob": backend.UPLOAD_OBJECT,
                            "Accept": "application/json"
                        },
                        success: function (oResponse) {
                            var sId = oResponse && oResponse.d ? oResponse.d.ID : "";

                            // a 201 without a document is still a failed upload
                            if (!sId || EMPTY_GUID.test(sId)) {
                                mSettings.error("");
                                return;
                            }
                            mSettings.success(sId);
                        },
                        error: function (oXhr) {
                            mSettings.error(readError(oXhr));
                        }
                    });
                },
                error: function (oXhr) {
                    mSettings.error(readError(oXhr));
                }
            });
        },

        /**
         * Simulated AIPrSet list, used while backend.AIPR_SET is false.
         * @param {object} mHandlers { success(aRequests), error(sMessage) }
         */
        listRequests: function (mHandlers) {
            loadMock("AIPrSet.json", mHandlers.success, mHandlers.error);
        },

        /**
         * Simulated AIPrSet('<Guid>'), used while backend.AIPR_DETAIL is false:
         * the list row, with mockdata/aiResponse.json as its JsonData string -
         * exactly the shape the real read will return.
         * @param {object} oRow the request as the list knows it
         * @param {object} mHandlers { success(oRequest), error(sMessage) }
         */
        readRequest: function (oRow, mHandlers) {
            later(function () {
                loadMock("aiResponse.json", function (oAiResult) {
                    mHandlers.success(jQuery.extend({}, oRow, {
                        JsonData: JSON.stringify(oAiResult)
                    }));
                }, mHandlers.error);
            });
        }

    };
});
