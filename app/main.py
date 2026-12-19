import streamlit as st

from app.database.database import Database

from app.duplicates.duplicate_analytics_service import (
    DuplicateAnalyticsService,
)

from app.duplicates.near_duplicate_analytics_service import (
    NearDuplicateAnalyticsService,
)

from app.services.scan_service import ScanService

from app.services.storage_analytics_service import (
    StorageAnalyticsService,
)


# ---------------------------------------------------------
# Page Configuration
# ---------------------------------------------------------

st.set_page_config(
    page_title="Digital Junk AI",
    page_icon="🧹",
    layout="wide",
)


# ---------------------------------------------------------
# Services
# ---------------------------------------------------------

database = Database()

storage_analytics_service = StorageAnalyticsService(
    database=database
)

duplicate_analytics_service = DuplicateAnalyticsService(
    database=database
)

near_duplicate_analytics_service = NearDuplicateAnalyticsService(
    database=database
)

scan_service = ScanService(
    database=database
)


# ---------------------------------------------------------
# Header
# ---------------------------------------------------------

st.title("🧹 Digital Junk AI")

st.caption(
    "Your AI-powered digital decluttering assistant."
)

st.divider()


# ---------------------------------------------------------
# Scan Section
# ---------------------------------------------------------

st.header("📂 Scan Directory")

directory = st.text_input(
    "Enter directory path",
    placeholder=r"C:\Users\YourName\Downloads",
)


if st.button("🔍 Start Scan", type="primary"):

    if not directory.strip():

        st.error("Please enter a directory path.")

    else:

        progress_bar = st.progress(0)

        status_text = st.empty()

        def update_progress(current, total, file_path):

            if total > 0:

                progress = current / total

                progress_bar.progress(progress)

            status_text.text(
                f"Scanning {current}/{total}: {file_path}"
            )

        try:

            with st.spinner("Scanning files..."):

                result = scan_service.scan(
                    directory,
                    progress_callback=update_progress,
                )

            progress_bar.progress(1.0)

            status_text.success(
                "Scan completed successfully."
            )

            st.success(
                f"Scan completed. "
                f"{result.successful_count} files processed."
            )

            if result.failed_count > 0:

                st.warning(
                    f"{result.failed_count} files could not be processed."
                )

        except Exception as error:

            st.error(
                f"Scan failed: {error}"
            )


st.divider()


# ---------------------------------------------------------
# Storage Overview
# ---------------------------------------------------------

st.header("💾 Storage Overview")

try:

    storage_summary = (
        storage_analytics_service
        .get_storage_summary()
    )

    col1, col2, col3 = st.columns(3)

    with col1:

        st.metric(
            "Total Files",
            storage_summary[0] if storage_summary else 0,
        )

    with col2:

        total_size_bytes = (
            storage_summary[1]
            if storage_summary
            else 0
        )

        total_size_mb = (
            total_size_bytes / (1024 * 1024)
        )

        st.metric(
            "Total Storage",
            f"{total_size_mb:.2f} MB",
        )

    with col3:

        st.metric(
            "File Types",
            len(
                storage_analytics_service
                .get_storage_by_extension()
            ),
        )

except Exception as error:

    st.warning(
        f"Storage analytics unavailable: {error}"
    )


st.divider()


# ---------------------------------------------------------
# Storage By Extension
# ---------------------------------------------------------

st.header("📊 Storage by Extension")

try:

    storage_by_extension = (
        storage_analytics_service
        .get_storage_by_extension()
    )

    if storage_by_extension:

        extension_data = []

        for row in storage_by_extension:

            extension_data.append(
                {
                    "Extension": row[0],
                    "Files": row[1],
                    "Storage (MB)": round(
                        row[2] / (1024 * 1024),
                        2,
                    ),
                }
            )

        st.dataframe(
            extension_data,
            use_container_width=True,
        )

    else:

        st.info(
            "No storage data available yet."
        )

except Exception as error:

    st.warning(
        f"Unable to load extension analytics: {error}"
    )


st.divider()


# ---------------------------------------------------------
# Storage By Category
# ---------------------------------------------------------

st.header("📁 Storage by Category")

try:

    storage_by_category = (
        storage_analytics_service
        .get_storage_by_category()
    )

    if storage_by_category:

        category_data = []

        for row in storage_by_category:

            category_data.append(
                {
                    "Category": row[0] or "Unknown",
                    "Files": row[1],
                    "Storage (MB)": round(
                        row[2] / (1024 * 1024),
                        2,
                    ),
                }
            )

        st.dataframe(
            category_data,
            use_container_width=True,
        )

    else:

        st.info(
            "No category data available yet."
        )

except Exception as error:

    st.warning(
        f"Unable to load category analytics: {error}"
    )


st.divider()


# ---------------------------------------------------------
# Largest Files
# ---------------------------------------------------------

st.header("📦 Largest Files")

try:

    largest_files = (
        storage_analytics_service
        .get_largest_files(limit=10)
    )

    if largest_files:

        largest_file_data = []

        for file in largest_files:

            largest_file_data.append(
                {
                    "File": file[1],
                    "Size (MB)": round(
                        file[5] / (1024 * 1024),
                        2,
                    ),
                }
            )

        st.dataframe(
            largest_file_data,
            use_container_width=True,
        )

    else:

        st.info(
            "No files available."
        )

except Exception as error:

    st.warning(
        f"Unable to load largest files: {error}"
    )


st.divider()


# ---------------------------------------------------------
# Exact Duplicate Insights
# ---------------------------------------------------------

st.header("♻️ Duplicate Insights")

try:

    duplicate_summary = (
        duplicate_analytics_service
        .get_duplicate_summary()
    )

    col1, col2, col3 = st.columns(3)

    with col1:

        st.metric(
            "Duplicate Groups",
            duplicate_summary.get(
                "duplicate_group_count",
                0,
            ),
        )

    with col2:

        st.metric(
            "Duplicate Files",
            duplicate_summary.get(
                "duplicate_file_count",
                0,
            ),
        )

    with col3:

        duplicate_storage_bytes = (
            duplicate_summary.get(
                "duplicate_storage_bytes",
                0,
            )
        )

        duplicate_storage_mb = (
            duplicate_storage_bytes
            / (1024 * 1024)
        )

        st.metric(
            "Recoverable Storage",
            f"{duplicate_storage_mb:.2f} MB",
        )


    # -----------------------------------------------------
    # Duplicate Group Explorer
    # -----------------------------------------------------

    largest_duplicate_groups = (
        duplicate_analytics_service
        .get_largest_duplicate_groups(
            limit=5
        )
    )

    if largest_duplicate_groups:

        st.subheader("Duplicate Groups")

        for group in largest_duplicate_groups:

            # Duplicate group is returned as a dictionary.

            group_id = group.get(
                "id",
                "",
            )

            file_count = group.get(
                "file_count",
                0,
            )

            total_size_bytes = group.get(
                "total_size_bytes",
                0,
            )

            duplicate_size_bytes = group.get(
                "duplicate_size_bytes",
                0,
            )

            total_size_mb = (
                total_size_bytes
                / (1024 * 1024)
            )

            duplicate_size_mb = (
                duplicate_size_bytes
                / (1024 * 1024)
            )

            with st.expander(
                f"♻️ Duplicate Group #{group_id} "
                f"— {file_count} files"
            ):

                # -----------------------------------------
                # Group Summary
                # -----------------------------------------

                col1, col2, col3 = st.columns(3)

                with col1:

                    st.metric(
                        "Files",
                        file_count,
                    )

                with col2:

                    st.metric(
                        "Total Size",
                        f"{total_size_mb:.2f} MB",
                    )

                with col3:

                    st.metric(
                        "Recoverable",
                        f"{duplicate_size_mb:.2f} MB",
                    )


                # -----------------------------------------
                # Files
                # -----------------------------------------

                st.markdown("#### 📄 Files")

                group_files = (
                    duplicate_analytics_service
                    .get_duplicate_group_files(
                        group_id
                    )
                )

                if group_files:

                    file_data = []

                    for file in group_files:

                        # Duplicate file is returned
                        # as a dictionary.

                        file_path = file.get(
                            "file_path",
                            "",
                        )

                        file_size_bytes = file.get(
                            "file_size_bytes",
                            0,
                        )

                        file_data.append(
                            {
                                "File": file_path,
                                "Size (MB)": round(
                                    file_size_bytes
                                    / (1024 * 1024),
                                    2,
                                ),
                            }
                        )

                    st.dataframe(
                        file_data,
                        use_container_width=True,
                        hide_index=True,
                    )

                else:

                    st.info(
                        "No files found in this duplicate group."
                    )

    else:

        st.info(
            "No exact duplicate groups found."
        )

except Exception as error:

    st.warning(
        f"Duplicate analytics unavailable: {error}"
    )


st.divider()


# ---------------------------------------------------------
# Near-Duplicate Insights
# ---------------------------------------------------------

st.header("🖼️ Near-Duplicate Insights")

try:

    near_duplicate_summary = (
        near_duplicate_analytics_service
        .get_near_duplicate_summary()
    )

    # Database returns:
    # (group_count, file_count, duplicate_storage_bytes)

    near_duplicate_group_count = (
        near_duplicate_summary[0]
        if near_duplicate_summary
        else 0
    )

    near_duplicate_file_count = (
        near_duplicate_summary[1]
        if near_duplicate_summary
        else 0
    )

    near_duplicate_storage_bytes = (
        near_duplicate_summary[2]
        if near_duplicate_summary
        else 0
    )

    col1, col2, col3 = st.columns(3)

    with col1:

        st.metric(
            "Near-Duplicate Groups",
            near_duplicate_group_count,
        )

    with col2:

        st.metric(
            "Near-Duplicate Files",
            near_duplicate_file_count,
        )

    with col3:

        near_duplicate_storage_mb = (
            near_duplicate_storage_bytes
            / (1024 * 1024)
        )

        st.metric(
            "Recoverable Storage",
            f"{near_duplicate_storage_mb:.2f} MB",
        )


    largest_near_duplicates = (
        near_duplicate_analytics_service
        .get_largest_near_duplicate_groups(
            limit=5
        )
    )

    if largest_near_duplicates:

        st.subheader(
            "Largest Near-Duplicate Groups"
        )

        near_duplicate_group_data = []

        for group in largest_near_duplicates:

            near_duplicate_group_data.append(
                {
                    "Group ID": group[0],
                    "Files": group[3],
                    "Total Size (MB)": round(
                        group[4]
                        / (1024 * 1024),
                        2,
                    ),
                    "Recoverable (MB)": round(
                        group[5]
                        / (1024 * 1024),
                        2,
                    ),
                    "Threshold": group[6],
                }
            )

        st.dataframe(
            near_duplicate_group_data,
            use_container_width=True,
        )

    else:

        st.info(
            "No near-duplicate image groups found."
        )

except Exception as error:

    st.warning(
        f"Near-duplicate analytics unavailable: {error}"
    )


st.divider()


# ---------------------------------------------------------
# Scan History
# ---------------------------------------------------------

st.header("🕘 Scan History")

try:

    scan_history = (
        storage_analytics_service
        .get_scan_history()
    )

    if scan_history:

        scan_history_data = []

        for scan in scan_history:

            scan_history_data.append(
                {
                    "Scan ID": scan[0],
                    "Directory": scan[1],
                    "Files Found": scan[4],
                    "Processed": scan[5],
                    "Failed": scan[6],
                    "Size (MB)": round(
                        scan[7] / (1024 * 1024),
                        2,
                    ),
                    "Status": scan[8],
                    "Created": scan[2],
                }
            )

        st.dataframe(
            scan_history_data,
            use_container_width=True,
        )

    else:

        st.info(
            "No scan history available."
        )

except Exception as error:

    st.warning(
        f"Unable to load scan history: {error}"
    )


st.divider()


# ---------------------------------------------------------
# Footer
# ---------------------------------------------------------

st.caption(
    "Digital Junk AI — Your AI-powered digital decluttering assistant."
)