exports.getFinancialYearSequence = (inputDate = new Date()) => {
    // SECURITY FIX: Prevent Financial Year boundary corruption in UTC serverless environments.
    // Force the date calculation into Indian Standard Time (IST).
    const istString = new Date(inputDate).toLocaleString("en-US", { timeZone: "Asia/Kolkata" });
    const istDate = new Date(istString);
    
    const month = istDate.getMonth() + 1;
    const year = istDate.getFullYear();
    
    // In India, FY starts in April
    const startYear = month >= 4 ? year : year - 1;
    const endYear = (startYear + 1).toString().slice(-2);
    
    // Format: "26-27"
    const fyLabel = `${startYear.toString().slice(-2)}-${endYear}`;
    
    return {
        label: fyLabel,
        dbKey: `cash_seq_FY_${startYear}_${endYear}` // e.g., cash_seq_FY_2026_27
    };
};