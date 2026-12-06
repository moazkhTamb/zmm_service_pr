sap.ui.define([
    "sap/ui/core/format/FileSizeFormat"
], function (FileSizeFormat) {
    "use strict";

    var oFileSizeFormat = FileSizeFormat.getInstance({
        binaryFilesize: false,
        maxFractionDigits: 1
    });

    return {

        /**
         * @param {number} iBytes file size in bytes
         * @returns {string} e.g. "245.3 KB"
         */
        fileSize: function (iBytes) {
            return iBytes ? oFileSizeFormat.format(iBytes) : "";
        },

        /**
         * @param {string} sDate yyyy-MM-dd
         * @returns {string} dd/MM/yyyy - text only, no Date object, no timezone shift
         */
        isoDate: function (sDate) {
            return /^\d{4}-\d{2}-\d{2}$/.test(sDate || "") ? sDate.split("-").reverse().join("/") : (sDate || "");
        },

        /**
         * @param {int} iMs an Edm.Time in milliseconds since midnight
         * @returns {string} "HH:mm"
         */
        time: function (iMs) {
            var iMinutes;

            if (iMs === null || iMs === undefined || iMs === "") {
                return "";
            }
            iMinutes = Math.floor(iMs / 60000);
            return ("0" + Math.floor(iMinutes / 60)).slice(-2) + ":" + ("0" + iMinutes % 60).slice(-2);
        }

    };
});
